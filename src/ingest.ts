import type { Account, Bookmark, Item, Plugin } from "./contracts";
import { merge, normalizeItem } from "./links";
import { loadPlugin } from "./plugins";
import { store } from "./store";

/** deleted: the user deleted it, so it stays out. known: already in this collection. merged: stored, gained the collection. new: a new bookmark. */
export type Filed = { status: "deleted" } | { status: "known" } | { status: "merged"; bookmark: Bookmark } | { status: "new"; bookmark: Bookmark };

/**
 * Files one item a platform reported as saved in a collection, the one path synced and captured items share,
 * so both write the same bookmark ids and never duplicate.
 * claimsLinks: the plugin also claims pasted links, so a link saved by hand counts as this item.
 * fillStubs: a stored partial stub (a captured save seen only by id) takes the fuller item; sync leaves stored posts as they are.
 */
export async function fileItem(
  account: Pick<Account, "id" | "plugin">,
  collection: string,
  raw: Item,
  opts: { claimsLinks: boolean; savedAt: string; fillStubs?: boolean; plugin?: Plugin<any> },
): Promise<Filed> {
  const normalized = normalizeItem(raw);
  const id = `${account.id}:${normalized.externalId}`;
  if (store.deleted(account.plugin, normalized.externalId)) return { status: "deleted" };
  const stored = store.bookmark(id) ?? (opts.claimsLinks ? store.claimed(account.plugin, normalized.externalId) : undefined);
  const filing = { account: account.id, plugin: account.plugin, collection };
  const plugin = () => opts.plugin ? Promise.resolve(opts.plugin) : loadPlugin(account.plugin).catch(() => undefined);
  const stub = opts.fillStubs && stored?.partial && stored.meta?.captureStub && !normalized.meta?.captureStub;
  if (stored && store.count({ ids: [stored.id], accountId: account.id, collection })) {
    if (!stub) return { status: "known" };
    const b = merge(stored, normalized, await plugin());
    store.saveBookmark(b, filing);
    return { status: "merged", bookmark: b };
  }
  // Already saved from another feed: only its collections grow, so notes, tags and saved media stay.
  if (stored) {
    const b = stored.collections.length && !stub ? stored : merge(stored, normalized, await plugin());
    if (stored.accountId === account.id) b.collections = [...new Set([...b.collections, collection])];
    store.saveBookmark(b, filing);
    return { status: "merged", bookmark: b };
  }
  const bookmark: Bookmark = {
    ...normalized,
    id,
    accountId: account.id,
    plugin: account.plugin,
    savedAt: normalized.savedAt ?? opts.savedAt,
    attachments: normalized.attachments ?? [],
    meta: normalized.meta ?? {},
    collections: [collection],
    tags: [],
  };
  store.saveBookmark(bookmark);
  return { status: "new", bookmark };
}
