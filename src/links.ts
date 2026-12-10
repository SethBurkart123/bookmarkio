import { normalise } from "../sync-server/url";
import type { Access, Account, Attachment, Bookmark, Handoff, Item, LinkMeta, Media, Plugin, SearchIndex, SyncContext } from "./contracts";
import { extractArticle } from "./article";
import { fetchPublic } from "./outbound";
import { loadPlugins, settingsOf } from "./plugins";
import { store } from "./store";

const MAX_CHARS = 2_000_000; // YouTube's Open Graph tags sit about 870 KB into the page
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTMLRewriter hands over attributes and text with their entities still encoded. */
const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(Number(`0${e.slice(1)}`)) : (ENTITIES[e.toLowerCase()] ?? m)));

function httpUrl(href: string, base?: string): URL | undefined {
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {}
}

/** The start of the page's HTML (empty for an error status or non-HTML) and the URL it ended up at. */
async function fetchPage(url: URL, requireHtml: boolean): Promise<{ source: string; finalUrl: string; isPdf: boolean }> {
  try {
    const res = await fetchPublic(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(10_000) });
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    const isPdf = res.ok && (mime === "application/pdf" || ((!mime || mime === "application/octet-stream") && /\.pdf$/i.test(new URL(res.url).pathname)));
    let source = "";
    if (res.ok && mime?.includes("html")) {
      const decoder = new TextDecoder();
      for await (const chunk of res.body!) {
        source += decoder.decode(chunk, { stream: true });
        if (source.length > MAX_CHARS) break; // leaving the loop cancels the download
      }
    } else {
      await res.body?.cancel();
      if (requireHtml && !isPdf) throw new Error(`HTTP ${res.status}: no HTML`);
    }
    return { source, finalUrl: res.url, isPdf };
  } catch (e) {
    if (e instanceof Error && e.name === "LocalNetwork") throw e;
    throw new Error(`Could not reach ${url.hostname}: ${e instanceof Error ? e.message : e}`, { cause: e });
  }
}

async function readMeta(url: URL, requireHtml = false): Promise<LinkMeta> {
  const { source, finalUrl, isPdf } = await fetchPage(url, requireHtml);
  const tags: Record<string, string> = {};
  const rels: Record<string, string> = {};
  let title = "";
  let titleDone = false;
  await new HTMLRewriter()
    .on("meta, link", {
      element(e) {
        const key = e.getAttribute("property") ?? e.getAttribute("name") ?? e.getAttribute("itemprop");
        const content = e.getAttribute("content");
        if (key && content) tags[key.toLowerCase()] ??= decode(content);
        const href = e.getAttribute("href");
        if (e.tagName === "link" && href) for (const rel of e.getAttribute("rel")?.toLowerCase().split(/\s+/) ?? []) rels[rel] ??= decode(href);
      },
    })
    .on('[itemprop="author"] [itemprop="name"]', {
      element(e) {
        const name = e.getAttribute("content");
        if (name) tags["schema:author"] ??= decode(name);
      },
    })
    .on("title", {
      text(t) {
        if (!titleDone) title += t.text;
        titleDone ||= t.lastInTextNode;
      },
    })
    .transform(new Response(source))
    .text();

  const first = (...keys: string[]) => keys.map((k) => tags[k]?.trim()).find(Boolean);
  const link = (href?: string) => (href ? httpUrl(href, finalUrl) : undefined);
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const published = Date.parse(first("article:published_time", "datepublished", "date") ?? "");
  return {
    extractArticle(this: LinkMeta) {
      try { return source ? extractArticle(source, finalUrl, this) : {}; }
      catch (e) { console.warn(`Article extraction failed for ${finalUrl}: ${e}`); return {}; }
    },
    isPdf,
    hasHtml: !!source,
    url: normalise(link(rels.canonical) ?? link(first("og:url")) ?? new URL(finalUrl)),
    title: first("og:title", "twitter:title") ?? (decode(title).trim() || host),
    siteName: first("og:site_name", "application-name") ?? host,
    description: first("og:description", "twitter:description", "description"),
    image: link(first("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"))?.href,
    video: link(first("og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"))?.href,
    favicon: link(rels.icon ?? rels["apple-touch-icon"] ?? "/favicon.ico")?.href,
    // article:author is often a profile URL, not a name.
    author: [first("author"), first("schema:author"), first("article:author"), first("twitter:creator")].find((a) => a && !httpUrl(a)),
    publishedAt: Number.isNaN(published) ? undefined : new Date(published).toISOString(),
  };
}

/** The collection of everything added by link, under whichever plugin owns it. */
export const ADDED = "Added";

/** The stored account if it is still this one: ids are reused after a delete, so signed-in work rechecks before it writes. */
export function stillOurs(account: Pick<Account, "id" | "uid">) {
  const now = store.account(account.id);
  return now?.uid === account.uid ? now : undefined;
}

/** One post through the account's signed-in page. Signed out marks the account needs_auth, as a sync does. */
export async function fetchPost(access: Access, plugin: Plugin, account: Account, url: URL, opts?: { replies?: boolean }) {
  const read = (page: SyncContext["page"]) => plugin.fetch!({ page, account, log: () => {}, settings: settingsOf(plugin) }, url, opts);
  try {
    return await access.withPage(account.profile, read, { separateTab: true });
  } catch (e) {
    if (e instanceof Error && e.name === "NeedsAuth" && stillOurs(account)) store.updateAccount(account.id, { status: "needs_auth" });
    throw e;
  }
}

/** A stored bookmark with a fresh read's content; the user's tags and note, its collections, savedAt and saved media stay. */
export function merge(stored: Bookmark, item: Item): Bookmark {
  type Place = { reviews?: { author?: string; avatar?: string; photos?: string[] }[] };
  const previousPlace = stored.meta.place as Place | undefined;
  const freshPlace = item.meta?.place as Place | undefined;
  const incoming = item.attachments ?? [];
  // A public Maps refresh returns review highlights. Keep the detailed reviews and their photos from a connected read.
  const reviews = Array.isArray(previousPlace?.reviews) ? previousPlace.reviews : [];
  const keepReviews = reviews.some(r => r?.author) && !(Array.isArray(freshPlace?.reviews) && freshPlace.reviews.some(r => r?.author));
  const reviewPhotos = keepReviews ? new Set(reviews.flatMap(r => [...r?.photos ?? [], ...(r?.avatar ? [r.avatar] : [])])) : undefined;
  const photos: Attachment[] = reviewPhotos ? [...reviewPhotos].filter(url => !incoming.some(a => a.url === url)).map(url => ({ type: "image", url })) : [];
  // CDN hosts and signed queries rotate, so saved files match by URL path; one the fresh read leaves out stays, after the fresh ones.
  const key = (a: Attachment) => stored.plugin === "web" ? a.url : URL.parse(a.url)?.pathname ?? a.url;
  const saved = new Map(stored.attachments.filter((a) => a.path).map((a) => [key(a), a]));
  const attachments = [...incoming, ...photos].map((a) => {
    const s = saved.get(key(a));
    saved.delete(key(a));
    return s ? { ...a, path: s.path, bytes: s.bytes } : a;
  });
  return {
    ...stored,
    ...item,
    externalId: stored.externalId,
    savedAt: stored.savedAt,
    attachments: [...attachments, ...saved.values()],
    article: item.article ?? stored.article,
    transcript: item.transcript ?? stored.transcript,
    meta: { ...(!item.transcript && stored.meta.autoCaptions ? { autoCaptions: stored.meta.autoCaptions } : {}), ...item.meta,
      ...(keepReviews ? { place: { ...(freshPlace ?? previousPlace), reviews } } : {}) },
    partial: item.partial,
    needsPageRead: undefined,
  };
}

/** Re-reads a stored post through its plugin's fetch and stores the merge; undefined when the post is gone, which drops its partial mark. */
export async function reload(deps: { access: Access; media: Media; index: SearchIndex }, plugin: Plugin, account: Account, stored: Bookmark, opts?: { replies?: boolean }) {
  const item = await fetchPost(deps.access, plugin, account, new URL(stored.url), opts);
  const current = store.bookmark(stored.id); // re-read: the fetch may have waited behind a sync that changed it
  if (!current || !stillOurs(account)) return;
  if (!item) {
    if (current.partial) store.saveBookmark({ ...current, partial: undefined });
    return;
  }
  const b = merge(current, item);
  store.saveBookmark(b);
  void deps.media.save(b);
  await deps.index.upsert(b);
  return b;
}

/** The item as a bookmark in ADDED: the stored one if it is saved already, with the item's content if it was fetched. */
function added(item: Item, plugin: string, accountId: string, fetched: boolean, handoff = false): Bookmark {
  const id = `${accountId}:${item.externalId}`;
  const stored = store.bookmark(id) ?? store.claimed(plugin, item.externalId);
  const b = stored
    ? fetched || (item.article && !stored.article) ? merge(stored, item) : stored
    : { ...item, id, accountId, plugin, savedAt: new Date().toISOString(), attachments: item.attachments ?? [], meta: item.meta ?? {}, collections: [], tags: [] };
  return handoff || b.collections.includes(ADDED) ? b : { ...b, collections: [...b.collections, ADDED] };
}

/** Tests shorten this; the app never does. */
export const claimWait = { ms: 10_000 };

/** The plugin's Item for the link; undefined when it passes, throws or gives no answer within claimWait, so one plugin never fails or hangs a save. */
async function claim(plugin: Plugin, url: URL, page: LinkMeta, propagateErrors = false): Promise<Item | undefined> {
  let timer: Timer | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(reject, claimWait.ms, new Error(`no answer in ${claimWait.ms} ms`))));
  try {
    const item = await Promise.race([plugin.fromUrl?.(url, page), late]);
    if (item && page.video && !item.attachments?.some(a => a.type === "video")) {
      item.attachments = [...item.attachments ?? [], { type: "video", url: page.video }];
    }
    return item;
  } catch (e) {
    if (propagateErrors) throw e;
    console.warn(`${plugin.id} could not claim ${url}: ${e}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the owning plugin again, with the public page this handoff skipped. */
export async function readHandoff(b: Bookmark, plugin: Plugin): Promise<Item | undefined> {
  const url = new URL(b.url);
  const details = (candidate: Bookmark) => plugin.previewDetails?.(candidate).catch(() => undefined);
  let page: LinkMeta;
  try {
    page = await readMeta(url, true);
  } catch (error) {
    if (error instanceof Error && error.name === "LocalNetwork") throw error;
    const patch = await details({ ...b, meta: {} });
    if (patch) return { externalId: b.externalId, url: b.url, title: b.title, text: b.text, author: b.author,
      createdAt: b.createdAt, attachments: b.attachments, ...patch, meta: { ...b.meta, ...patch.meta } };
    throw error;
  }
  const item = await claim(plugin, url, page, true);
  if (!item) return;
  const attachments = item.attachments ?? [];
  const fresh: Item = {
    ...item,
    title: item.title || page.title,
    text: item.text || page.description || "",
    attachments: page.image && !attachments.some(a => a.type === "image")
      ? [...attachments, { type: "image", url: page.image }] : attachments,
    meta: { siteName: page.siteName, favicon: page.favicon, ...item.meta },
  };
  if (!plugin.previewDetails) return fresh;
  const patch = await details({ ...b, ...fresh, attachments: fresh.attachments ?? [], meta: fresh.meta ?? {} });
  return { ...fresh, ...patch, meta: { ...b.meta, ...fresh.meta, ...patch?.meta } };
}

// Signed-in reads of pasted links for two minutes, by plugin and link, so the save after a preview does not load the page again.
const reads = new Map<string, Item>();
const previews = new Map<string, Promise<Partial<Item> | undefined>>();

/**
 * What a pasted link would be stored as, and every platform plugin that claims it; stores nothing. The chosen claimant
 * (the first by default) reads it. Throws a readable error; a local-network link is only an error for a preview, a save keeps it unread.
 * quick skips the signed-in read (using a recent one if there is one); unread then says that read is still to be done.
 */
export async function resolveLink(href: string, access: Access | undefined, preview = false, choice?: string, quick = false, bulk?: { item: Handoff; plugins: Plugin[] }): Promise<{ bookmark: Bookmark; claims: Plugin[]; unread?: boolean }> {
  const url = httpUrl(href);
  if (!url) throw new Error(`Not an http(s) link: ${href}`);
  // web takes every link, so the others are asked first.
  const plugins = (bulk?.plugins ?? await loadPlugins()).sort((a, b) => Number(a.id === "web") - Number(b.id === "web"));

  const bare: LinkMeta = { url: normalise(url), title: bulk?.item.title || url.hostname, siteName: url.hostname };
  const readPage = () =>
    readMeta(url).catch((e) => {
      if (preview || e.name !== "LocalNetwork") throw e;
      return bare;
    });
  const reader = (p: Plugin) => (p.fetch ? store.accounts().find((a) => a.plugin === p.id && a.status !== "needs_auth") : undefined);
  const key = (p: Plugin) => `${p.id} ${url.href}`;
  // Each plugin is asked once (a claim may call its public API): with the page's metadata, unless a signed-in read may make the page unneeded.
  const pageFirst = !!bulk || !plugins.some((p) => reader(p) && (!quick || reads.has(key(p))));
  const first = pageFirst && !bulk ? await readPage() : bare;
  const claimed = await Promise.all(plugins.map((p) => (p.id === "web" ? undefined : claim(p, url, first))));
  const claims = plugins.filter((_, i) => claimed[i]);
  const chosen = choice === undefined ? claims[0] : claims.find((p) => p.id === choice);
  if (choice !== undefined && choice !== "web" && !chosen) throw new Error(`${choice} does not take this link`);
  const account = !bulk && chosen && reader(chosen);
  if (chosen && account && access) {
    let item = reads.get(key(chosen));
    if (!item && !quick) {
      item = await fetchPost(access, chosen, account, url).catch((e) => void console.warn(`${chosen.id} could not read ${url}: ${e}`));
      if (item) {
        reads.set(key(chosen), item);
        setTimeout(() => reads.delete(key(chosen)), 120_000).unref();
      }
    }
    if (item) return { bookmark: added(item, chosen.id, account.id, true), claims };
  }

  const page = pageFirst ? first : await readPage();
  for (const plugin of [chosen, plugins.find((p) => p.id === "web")]) {
    if (!plugin) continue;
    const item = pageFirst && plugin === chosen ? claimed[plugins.indexOf(plugin)] : await claim(plugin, url, page);
    if (!item) continue;
    // Under the plugin's account when there is one, so the link merges with its synced copy.
    const accountId = store.accounts().find((a) => a.plugin === plugin.id)?.id ?? plugin.id;
    const saved = bulk && plugin.fetch ? { ...item, partial: true as const } : item;
    const bookmark = added(saved, plugin.id, accountId, !bulk && plugin.id === "web" && !!item.article, !!bulk);
    if (!bulk && plugin.previewDetails) {
      const cacheKey = key(plugin);
      let pending = previews.get(cacheKey);
      if (!pending) {
        pending = plugin.previewDetails(bookmark).catch(() => undefined);
        previews.set(cacheKey, pending);
        setTimeout(() => previews.delete(cacheKey), 120_000).unref();
      }
      const patch = await pending;
      if (patch) return { bookmark: { ...bookmark, ...patch, meta: { ...bookmark.meta, ...patch.meta } }, claims };
    }
    return { bookmark, claims, unread: quick && !!account };
  }
  throw new Error("No plugin takes links: plugins/web.ts is missing");
}

/**
 * Once: links added before the rename to ADDED sat in "Links". Moves only the unambiguous ones, web links and posts whose
 * only collection is "Links" on an account with no feed of that name, so a real playlist called "Links" stays.
 */
export function moveLinks() {
  if (store.setting("linksMoved", false)) return;
  for (const b of store.bookmarks({ collection: "Links" })) {
    const feed = store.account(b.accountId)?.feeds?.some((f) => f.name === "Links");
    if (b.plugin !== "web" && (feed || b.collections.length > 1)) continue;
    store.saveBookmark({ ...b, collections: [...new Set(b.collections.map((c) => (c === "Links" ? ADDED : c)))] });
  }
  store.setSetting("linksMoved", true);
}

/** File a claim without fetching the page or opening a signed-in session. */
export async function fileHandoff(item: Handoff, account: Pick<Account, "id" | "plugin" | "uid">, collection: string, plugins: Plugin[]) {
  const { bookmark } = await resolveLink(item.url, undefined, false, undefined, true, { item, plugins });
  if (account.uid && !stillOurs(account)) throw new Error("account deleted");
  const stored = store.claimed(bookmark.plugin, bookmark.externalId);
  const filing = { account: account.id, plugin: account.plugin, collection, folder: item.folder ?? [] };
  if (stored) {
    const tags = [...new Set([...stored.tags, ...(item.tags ?? [])])];
    const note = stored.note || item.note;
    if (tags.length !== stored.tags.length || note !== stored.note) {
      const updated = { ...stored, tags, note };
      store.saveBookmark(updated, filing);
      return { bookmark: updated, fresh: false, updated: true };
    }
    store.fileBookmark(stored, filing);
    return { bookmark: stored, fresh: false };
  }
  if (store.deleted(bookmark.plugin, bookmark.externalId)) return { bookmark, fresh: false };
  if (item.savedAt && Number.isFinite(Date.parse(item.savedAt))) bookmark.savedAt = new Date(item.savedAt).toISOString();
  if (item.tags?.length) bookmark.tags = [...new Set(item.tags)];
  if (item.note) bookmark.note = item.note;
  bookmark.needsPageRead = true;
  store.saveBookmark(bookmark, filing);
  return { bookmark, fresh: true };
}
