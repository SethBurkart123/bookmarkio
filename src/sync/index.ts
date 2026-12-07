import { COMPLETE_PER_RUN, type Access, type Account, type Bookmark, type Feed, type Identity, type Item, type Media, type SearchIndex, type Sync } from "../contracts";
import { reload } from "../links";
import { loadPlugin, settingsOf } from "../plugins";
import { store } from "../store";

const KNOWN_IN_A_ROW = 20;
const FAILURES_BEFORE_PAUSE = 3;
const TICK_MS = 60_000;
const EVERY_MS = 30 * 60_000;
// Completing posts reads the user's real account one page at a time, so a run does a few, slowly.
const COMPLETE_PAUSE_MS = 3_000;
const PROGRESS_MS = 1_000;

/** The message plus the top of the stack: what an agent repairing the plugin needs. */
const errorText = (e: unknown) =>
  e instanceof Error
    ? [e.message, ...(e.stack ?? "").split("\n").filter((l) => l.trimStart().startsWith("at ")).slice(0, 5)].join("\n")
    : String(e);

/** Runs fn for each bookmark one at a time in the background, so a first sync of thousands never fires thousands at once. */
function inBackground(label: string, fn: (b: Bookmark) => Promise<void>) {
  let tail = Promise.resolve();
  return (id: string, log: (m: string) => void) => {
    // Read when its turn comes: a bookmark deleted meanwhile, with its account, must not be written back.
    tail = tail.then(() => {
      const b = store.bookmark(id);
      return b && fn(b);
    }).catch((e) => log(`${label} ${id} failed: ${errorText(e)}`));
  };
}

/** Puts progress on the account, at most once a second. */
function reporter(accountId: string) {
  let last = 0;
  return (progress: Account["progress"]) => {
    if (Date.now() - last < PROGRESS_MS) return;
    last = Date.now();
    store.updateAccount(accountId, { progress });
  };
}

/** pauseMs: between completed posts; tests set it to 0. */
export function createSync(deps: { access: Access; media: Media; index: SearchIndex; pauseMs?: number }): Sync {
  const logs = new Map<string, string[]>();
  const failures = new Map<string, number>();
  const lastAttempt = new Map<string, number>();
  const queued = new Set<string>();
  const cancelled = new Set<string>();
  let queue = Promise.resolve();
  const saveMedia = inBackground("media", (b) => deps.media.save(b));
  const index = inBackground("index", (b) => deps.index.upsert(b));

  /**
   * Loads the plugin fresh, hands its feed list to listed, then, feed by feed, hands each item to the feed's handler
   * until the feed ends or the handler returns true, then calls walked. A feed whose startFeed returns no handler is skipped.
   */
  async function pull(
    account: Account,
    log: (m: string) => void,
    found: (patch: { feeds?: Feed[]; identity?: Identity }) => void,
    startFeed: (feed: Feed) => ((item: Item) => boolean) | undefined,
    walked?: (feed: Feed) => void,
  ) {
    const plugin = await loadPlugin(account.plugin);
    if (!plugin.feeds || !plugin.sync) throw new Error(`${plugin.name} has nothing to sync`);
    await deps.access.withPage(account.profile, async (page) => {
      const ctx = { page, account, log, settings: settingsOf(plugin) };
      // Stored before feeds, so a sign-in shows who it is after one page load, even if the sync then fails.
      const identity = await plugin.whoami?.(ctx).catch(() => undefined);
      if (identity) found({ identity });
      const feeds = await plugin.feeds!(ctx);
      found({ feeds });
      for (const feed of feeds) {
        const onItem = startFeed(feed);
        if (!onItem) continue;
        for await (const item of plugin.sync!(ctx, feed)) if (onItem(item)) break;
        walked?.(feed);
      }
    });
  }

  async function syncNow(accountId: string) {
    const lines: string[] = [];
    const log = (m: string) => void lines.push(m);
    logs.set(accountId, lines);
    const startMs = Date.now();
    const report = reporter(accountId);
    let fresh = 0;
    // Ids are reused after a delete, so every write checks the stored account is still the one this run started on.
    const uid = store.account(accountId)?.uid;
    const ours = () => {
      const a = store.account(accountId);
      if (!a || a.uid !== uid) throw new Error("account deleted");
      if (cancelled.has(accountId)) throw new Error("cancelled");
      return a;
    };
    const update = (patch: Partial<Account>) => (ours(), store.updateAccount(accountId, patch));
    try {
      const account = update({ status: "syncing" });
      log(`started ${account.plugin} sync`);
      // Stored before any item, so the UI shows a switch per feed while a first sync is still running.
      const found = (patch: { feeds?: Feed[]; identity?: Identity }) => void update(patch);
      // Stopping on known items is only safe in a feed walked to its end before: an interrupted first walk resumes past them.
      const walked = (feed: Feed) => {
        const done = ours().feedsDone ?? [];
        if (!done.includes(feed.id)) update({ feedsDone: [...done, feed.id] });
      };
      await pull(account, log, found, (feed) => {
        // Read per feed, so switching one off mid-run applies to the feeds not started yet.
        const { feedsOff, feedsDone = [] } = ours();
        let seen = 0;
        report({ feed: feed.name, seen, fresh });
        if (feedsOff?.includes(feed.id)) {
          log(`feed ${feed.name}: off, skipped`);
          return;
        }
        log(`feed ${feed.name}`);
        // Unmarked until this walk ends: an interrupted run's saved items must not stop the next run before older unsaved ones.
        const wasDone = feedsDone.includes(feed.id);
        if (wasDone) update({ feedsDone: feedsDone.filter((id) => id !== feed.id) });
        let known = 0;
        return (item) => {
          // Deleting an account in a shared profile does not wait for its run, so the run stops itself.
          ours();
          report({ feed: feed.name, seen: ++seen, fresh });
          const id = `${accountId}:${item.externalId}`;
          const stored = store.bookmark(id);
          if (stored?.collections.includes(feed.name)) {
            if (feed.unordered || !wasDone || ++known < KNOWN_IN_A_ROW) return false;
            log(`${feed.name}: stopped after ${KNOWN_IN_A_ROW} known in a row`);
            return true;
          }
          known = 0;
          // Already saved from another feed: only its collections grow, so notes, tags and saved media stay.
          if (stored) {
            store.saveBookmark({ ...stored, collections: [...stored.collections, feed.name] });
            return false;
          }
          const bookmark: Bookmark = {
            ...item,
            id,
            accountId,
            plugin: account.plugin,
            // Items without a savedAt keep the platform's order inside this run.
            savedAt: item.savedAt ?? new Date(startMs - fresh).toISOString(),
            attachments: item.attachments ?? [],
            meta: item.meta ?? {},
            collections: [feed.name],
            tags: [],
          };
          store.saveBookmark(bookmark);
          fresh++;
          saveMedia(id, log);
          index(id, log);
          return false;
        };
      }, walked);
      log(`${fresh} new`);
      failures.delete(accountId);
      update({ lastSyncedAt: new Date().toISOString(), lastError: undefined });
      return fresh;
    } catch (e) {
      if (cancelled.has(accountId)) {
        log("cancelled"); // not a failure; run() sets it idle
        return;
      }
      const error = errorText(e);
      log(`${fresh} new; failed: ${error}`);
      if (e instanceof Error && e.name === "NeedsAuth") {
        update({ status: "needs_auth" });
        return;
      }
      const count = (failures.get(accountId) ?? 0) + 1;
      failures.set(accountId, count);
      update({ status: count >= FAILURES_BEFORE_PAUSE ? "paused" : "idle", lastError: error });
    }
  }

  /** With the account's full switch on, completes its partial bookmarks newest first. Its failures never pause the account. */
  async function complete(accountId: string, fresh: number) {
    const account = store.account(accountId);
    const plugin = account?.full && (await loadPlugin(account.plugin));
    if (!plugin || !plugin.fetch) return;
    const log = (m: string) => void logs.get(accountId)?.push(m);
    const report = reporter(accountId);
    const total = store.count({ accountId, partial: true });
    let done = 0;
    let failed = 0;
    for (const [i, b] of store.bookmarks({ accountId, partial: true, limit: COMPLETE_PER_RUN }).entries()) {
      if (i) await Bun.sleep(deps.pauseMs ?? COMPLETE_PAUSE_MS);
      const now = store.account(accountId);
      if (!now || now.uid !== account.uid || !now.full) break; // deleted or switched off
      if (cancelled.has(accountId)) {
        log("cancelled");
        break;
      }
      report({ fresh, full: { done, left: total - done } });
      try {
        await reload(deps, plugin, account, b);
        done++;
        failed = 0;
      } catch (e) {
        log(`${b.id} not completed: ${errorText(e)}`);
        if ((e instanceof Error && e.name === "NeedsAuth") || ++failed === FAILURES_BEFORE_PAUSE) break; // fetchPost marked needs_auth
      }
    }
    log(`${done} completed, ${store.count({ accountId, partial: true })} left`);
  }

  function run(accountId: string): Promise<void> {
    if (queued.has(accountId)) return Promise.resolve();
    queued.add(accountId);
    lastAttempt.set(accountId, Date.now());
    // One queue for every account: one browser at a time. The catch only fires if the account vanished mid-run.
    queue = queue
      .then(() => syncNow(accountId))
      .then(async (fresh) => {
        if (fresh !== undefined) await complete(accountId, fresh);
      })
      .catch((e) => void logs.get(accountId)?.push(`aborted: ${errorText(e)}`))
      .finally(() => {
        queued.delete(accountId);
        cancelled.delete(accountId);
        // Failures and sign-outs set their own status; a finished or cancelled run goes back to idle.
        const a = store.account(accountId);
        if (a) store.updateAccount(accountId, { status: a.status === "syncing" ? "idle" : a.status, progress: undefined });
      });
    return queue;
  }

  function tick() {
    const now = Date.now();
    for (const a of store.accounts()) {
      // After a restart, the last successful sync stands in for the last attempt.
      const last = lastAttempt.get(a.id) ?? (a.lastSyncedAt ? Date.parse(a.lastSyncedAt) : 0);
      if (a.enabled && a.status === "idle" && now - last >= EVERY_MS) void run(a.id);
    }
  }

  return {
    start() {
      // Once, for libraries synced before feedsDone: an account whose last sync succeeded counts its feeds as walked (not the ones off).
      if (!store.setting("feedsDone", false)) {
        for (const a of store.accounts())
          if (a.status === "idle" && a.lastSyncedAt && !a.lastError)
            store.updateAccount(a.id, { feedsDone: (a.feeds ?? []).map((f) => f.id).filter((id) => !a.feedsOff?.includes(id)) });
        store.setSetting("feedsDone", true);
      }
      for (const a of store.accounts()) if (a.status === "syncing") store.updateAccount(a.id, { status: "idle", progress: undefined });
      tick();
      setInterval(tick, TICK_MS);
    },

    run,

    cancel(accountId) {
      if (queued.has(accountId)) cancelled.add(accountId);
    },

    async test(accountId, limit = 5) {
      const feeds: { feed: Feed; items: Item[] }[] = [];
      const lines: string[] = [];
      try {
        const account = store.account(accountId);
        if (!account) throw new Error(`Unknown account: ${accountId}`);
        // Ignores feedsOff: a repair needs to see every feed.
        await pull(account, (m) => void lines.push(m), () => {}, (feed) => {
          const items: Item[] = [];
          feeds.push({ feed, items });
          return (item) => items.push(item) >= limit;
        });
        return { feeds, log: lines };
      } catch (e) {
        return { feeds, log: lines, error: errorText(e) };
      }
    },

    log: (accountId) => logs.get(accountId) ?? [],
  };
}
