import type { SearchIndex } from "./contracts";
import { loadPlugins } from "./plugins";
import { store, subscribe } from "./store";

const PAUSE_MS = 2_000; // between public reads, so a backfill of thousands stays under the platform's rate limit
const LIMITED_MS = 15 * 60_000; // after the platform answers 429

const todo = new Set<string>();
const first: string[] = []; // opened by the user: read before the backlog
let queue: ((id: string) => void) | undefined; // set by startEnrich

/** Reads this post next, ahead of the backlog, so an opened post gains its description and transcript soon. */
export function enrichFirst(id: string) {
  if (!queue) return;
  first.push(id);
  queue(id);
}

/** Runs each plugin's enrich (see Plugin.enrich) one post at a time: every stored post now, then each one as it is saved. */
export function startEnrich(index: SearchIndex, pauseMs = PAUSE_MS) {
  let running: Promise<void> | undefined;

  async function drain() {
    try {
      const plugins = new Map((await loadPlugins()).flatMap((p) => (p.enrich ? [[p.id, p] as const] : [])));
      for (let id; (id = first.shift() ?? todo.values().next().value); ) {
        if (!todo.delete(id)) continue; // already read since it was asked for first
        const b = store.bookmark(id);
        const plugin = b && plugins.get(b.plugin);
        if (!plugin) continue;
        try {
          const patch = await plugin.enrich!(b);
          if (!patch) continue; // nothing was read, so no pause
          const now = store.bookmark(id); // re-read: tagged or deleted meanwhile
          if (now) {
            const next = { ...now, ...patch, meta: { ...now.meta, ...patch.meta } };
            store.saveBookmark(next);
            await index.upsert(next);
          }
        } catch (e) {
          console.warn(`enrich ${id}: ${e instanceof Error ? e.message : e}`);
          if (/\b429\b/.test(String(e))) await Bun.sleep(LIMITED_MS);
        }
        await Bun.sleep(pauseMs);
      }
    } finally {
      running = undefined;
    }
  }

  const add = (id: string) => {
    todo.add(id);
    running ??= drain();
  };
  queue = add;
  subscribe((e) => e.type === "bookmark" && add(e.id));
  for (const b of store.bookmarks()) add(b.id);
}
