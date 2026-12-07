import type { Access, Account, Bookmark, Feed, Item, Media, SearchIndex, Sync } from "../contracts";
import { loadPlugin } from "../plugins";
import { store } from "../store";

const KNOWN_IN_A_ROW = 20;
const FAILURES_BEFORE_PAUSE = 3;
const TICK_MS = 60_000;
const EVERY_MS = 30 * 60_000;

/** The message plus the top of the stack: what an agent repairing the plugin needs. */
const errorText = (e: unknown) =>
  e instanceof Error
    ? [e.message, ...(e.stack ?? "").split("\n").filter((l) => l.trimStart().startsWith("at ")).slice(0, 5)].join("\n")
    : String(e);

/** Runs fn for each bookmark one at a time in the background, so a first sync of thousands never fires thousands at once. */
function inBackground(label: string, fn: (b: Bookmark) => Promise<void>) {
  let tail = Promise.resolve();
  return (b: Bookmark, log: (m: string) => void) => {
    tail = tail.then(() => fn(b)).catch((e) => log(`${label} ${b.id} failed: ${errorText(e)}`));
  };
}

export function createSync(deps: { access: Access; media: Media; index: SearchIndex }): Sync {
  const logs = new Map<string, string[]>();
  const failures = new Map<string, number>();
  const lastAttempt = new Map<string, number>();
  const queued = new Set<string>();
  let queue = Promise.resolve();
  const saveMedia = inBackground("media", (b) => deps.media.save(b));
  const index = inBackground("index", (b) => deps.index.upsert(b));

  /**
   * Loads the plugin fresh, hands its feed list to listed, then, feed by feed, hands each item to the feed's handler
   * until the feed ends or the handler returns true. A feed whose startFeed returns no handler is skipped.
   */
  async function pull(
    account: Account,
    log: (m: string) => void,
    listed: (feeds: Feed[]) => void,
    startFeed: (feed: Feed) => ((item: Item) => boolean) | undefined,
  ) {
    const plugin = await loadPlugin(account.plugin);
    if (!plugin.feeds || !plugin.sync) throw new Error(`${plugin.name} has nothing to sync`);
    await deps.access.withPage(account.profile, async (page) => {
      const ctx = { page, account, log };
      const feeds = await plugin.feeds!(ctx);
      listed(feeds);
      for (const feed of feeds) {
        const onItem = startFeed(feed);
        if (!onItem) continue;
        for await (const item of plugin.sync!(ctx, feed)) if (onItem(item)) break;
      }
    });
  }

  async function syncNow(accountId: string) {
    const lines: string[] = [];
    const log = (m: string) => void lines.push(m);
    logs.set(accountId, lines);
    const startMs = Date.now();
    let fresh = 0;
    try {
      const account = store.updateAccount(accountId, { status: "syncing" });
      log(`started ${account.plugin} sync`);
      // Stored before any item, so the UI shows a switch per feed while a first sync is still running.
      const listed = (feeds: Feed[]) => void store.updateAccount(accountId, { feeds });
      await pull(account, log, listed, (feed) => {
        // Read per feed, so switching one off mid-run applies to the feeds not started yet.
        if (store.account(accountId)?.feedsOff?.includes(feed.id)) {
          log(`feed ${feed.name}: off, skipped`);
          return;
        }
        log(`feed ${feed.name}`);
        let known = 0;
        return (item) => {
          // Deleting an account in a shared profile does not wait for its run, so the run stops itself.
          if (!store.account(accountId)) throw new Error("account deleted");
          const id = `${accountId}:${item.externalId}`;
          const stored = store.bookmark(id);
          if (stored?.collections.includes(feed.name)) {
            if (feed.unordered || ++known < KNOWN_IN_A_ROW) return false;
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
          saveMedia(bookmark, log);
          index(bookmark, log);
          return false;
        };
      });
      log(`${fresh} new`);
      failures.delete(accountId);
      store.updateAccount(accountId, { status: "idle", lastSyncedAt: new Date().toISOString(), lastError: undefined });
    } catch (e) {
      const error = errorText(e);
      log(`${fresh} new; failed: ${error}`);
      if (e instanceof Error && e.name === "NeedsAuth") {
        store.updateAccount(accountId, { status: "needs_auth" });
        return;
      }
      const count = (failures.get(accountId) ?? 0) + 1;
      failures.set(accountId, count);
      store.updateAccount(accountId, { status: count >= FAILURES_BEFORE_PAUSE ? "paused" : "idle", lastError: error });
    }
  }

  function run(accountId: string): Promise<void> {
    if (queued.has(accountId)) return Promise.resolve();
    queued.add(accountId);
    lastAttempt.set(accountId, Date.now());
    // One queue for every account: one browser at a time. The catch only fires if the account vanished mid-run.
    queue = queue
      .then(() => syncNow(accountId))
      .catch((e) => void logs.get(accountId)?.push(`aborted: ${errorText(e)}`))
      .finally(() => queued.delete(accountId));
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
      for (const a of store.accounts()) if (a.status === "syncing") store.updateAccount(a.id, { status: "idle" });
      tick();
      setInterval(tick, TICK_MS);
    },

    run,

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
