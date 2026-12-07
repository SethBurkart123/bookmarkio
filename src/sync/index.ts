import type { Access, Account, Bookmark, Item, Media, SearchIndex, Sync } from "../contracts";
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

  /** Loads the plugin fresh and feeds its items to onItem until the feed ends or onItem returns true. */
  async function pull(account: Account, log: (m: string) => void, onItem: (item: Item) => boolean) {
    const plugin = await loadPlugin(account.plugin);
    await deps.access.withPage(account.id, async (page) => {
      for await (const item of plugin.sync({ page, account, log })) if (onItem(item)) return;
    });
  }

  async function syncNow(accountId: string) {
    const lines: string[] = [];
    const log = (m: string) => void lines.push(m);
    logs.set(accountId, lines);
    const startMs = Date.now();
    let fresh = 0;
    let known = 0;
    try {
      const account = store.updateAccount(accountId, { status: "syncing" });
      log(`started ${account.plugin} sync`);
      await pull(account, log, (item) => {
        const id = `${accountId}:${item.externalId}`;
        if (store.has(id)) return ++known >= KNOWN_IN_A_ROW;
        known = 0;
        const bookmark: Bookmark = {
          ...item,
          id,
          accountId,
          plugin: account.plugin,
          // Items without a savedAt keep the platform's order inside this run.
          savedAt: item.savedAt ?? new Date(startMs - fresh).toISOString(),
          attachments: item.attachments ?? [],
          meta: item.meta ?? {},
        };
        store.saveBookmark(bookmark);
        fresh++;
        saveMedia(bookmark, log);
        index(bookmark, log);
        return false;
      });
      log(`${fresh} new; stopped: ${known >= KNOWN_IN_A_ROW ? `${KNOWN_IN_A_ROW} known in a row` : "end of feed"}`);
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
      if (a.status === "idle" && now - last >= EVERY_MS) void run(a.id);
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
      const items: Item[] = [];
      const lines: string[] = [];
      try {
        const account = store.account(accountId);
        if (!account) throw new Error(`Unknown account: ${accountId}`);
        await pull(account, (m) => void lines.push(m), (item) => items.push(item) >= limit);
        return { items, log: lines };
      } catch (e) {
        return { items, log: lines, error: errorText(e) };
      }
    },

    log: (accountId) => logs.get(accountId) ?? [],
  };
}
