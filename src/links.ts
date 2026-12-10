import { normalise } from "../sync-server/url";
import type { Access, Account, Attachment, Bookmark, Handoff, Item, LinkMeta, MatchResult, Media, Plugin, SearchIndex, SyncContext } from "./contracts";
import { extractArticle } from "./article";
import { fetchPublic } from "./outbound";
import { loadPlugins, settingsOf } from "./plugins";
import { createPublicContext } from "./sdk";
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

/** Populate `author` from `creator.name` when a plugin yields a structured `creator`. */
export function normalizeItem<Meta>(item: Item<Meta>): Item<Meta> {
  if (item.creator && !item.author) return { ...item, author: item.creator.name };
  return item;
}

/** One post through the account's signed-in page. Signed out marks the account needs_auth, as a sync does. */
export async function fetchPost(access: Access, plugin: Plugin<any>, account: Account, url: URL, opts?: { replies?: boolean }) {
  const read = (page: SyncContext["page"]) => plugin.fetch!({ page, account, log: () => {}, settings: settingsOf(plugin) }, url, opts);
  try {
    const item = await access.withPage(account.profile, read, { separateTab: true, captureOnError: account.id });
    return item ? normalizeItem(item) : undefined;
  } catch (e) {
    if (e instanceof Error && e.name === "NeedsAuth" && stillOurs(account)) store.updateAccount(account.id, { status: "needs_auth" });
    throw e;
  }
}

/** A stored bookmark with a fresh read's content; the user's tags and note, its collections, savedAt and saved media stay. */
export function merge(stored: Bookmark, rawItem: Item, plugin?: Plugin<any>): Bookmark {
  const item = normalizeItem(rawItem);
  const custom = plugin?.merge?.(stored, item);
  const incoming = custom?.attachments ?? item.attachments ?? [];
  // CDN hosts and signed queries rotate, so saved files match by URL path; one the fresh read leaves out stays, after the fresh ones.
  const key = (a: Attachment) => stored.plugin === "web" ? a.url : URL.parse(a.url)?.pathname ?? a.url;
  const saved = new Map(stored.attachments.filter((a) => a.path).map((a) => [key(a), a]));
  const attachments = incoming.map((a) => {
    const s = saved.get(key(a));
    saved.delete(key(a));
    return s ? { ...a, path: s.path, bytes: s.bytes } : a;
  });
  return {
    ...stored,
    ...item,
    ...custom,
    externalId: stored.externalId,
    savedAt: stored.savedAt,
    attachments: [...attachments, ...saved.values()],
    article: custom?.article ?? item.article ?? stored.article,
    transcript: custom?.transcript ?? item.transcript ?? stored.transcript,
    creator: custom?.creator ?? item.creator ?? stored.creator,
    site: custom?.site ?? item.site ?? stored.site,
    meta: { ...(item.meta ?? {}), ...(custom?.meta ?? {}) },
    partial: item.partial,
    needsPageRead: undefined,
  };
}

/** Re-reads a stored post through its plugin's fetch and stores the merge; undefined when the post is gone, which drops its partial mark. */
export async function reload(deps: { access: Access; media: Media; index: SearchIndex }, plugin: Plugin<any>, account: Account, stored: Bookmark, opts?: { replies?: boolean }) {
  const item = await fetchPost(deps.access, plugin, account, new URL(stored.url), opts);
  const current = store.bookmark(stored.id); // re-read: the fetch may have waited behind a sync that changed it
  if (!current || !stillOurs(account)) return;
  if (!item) {
    if (current.partial) store.saveBookmark({ ...current, partial: undefined });
    return;
  }
  const b = merge(current, item, plugin);
  store.saveBookmark(b);
  void deps.media.save(b);
  await deps.index.upsert(b);
  return b;
}

/** The item as a bookmark in ADDED: the stored one if it is saved already, with the item's content if it was fetched. */
function added(rawItem: Item, plugin: Plugin<any> | string, accountId: string, fetched: boolean, handoff = false): Bookmark {
  const item = normalizeItem(rawItem);
  const pluginId = typeof plugin === "string" ? plugin : plugin.id;
  const pluginObj = typeof plugin === "string" ? undefined : plugin;
  const id = `${accountId}:${item.externalId}`;
  const stored = store.bookmark(id) ?? store.claimed(pluginId, item.externalId);
  const b = stored
    ? fetched || (item.article && !stored.article) ? merge(stored, item, pluginObj) : stored
    : { ...item, id, accountId, plugin: pluginId, savedAt: new Date().toISOString(), attachments: item.attachments ?? [], meta: item.meta ?? {}, collections: [], tags: [] };
  return handoff || b.collections.includes(ADDED) ? b : { ...b, collections: [...b.collections, ADDED] };
}

/** Tests shorten this; the app never does. */
export const claimWait = { ms: 10_000 };

function normalizeMatch(res: MatchResult, url: URL): { externalId: string; url: string } | undefined {
  if (!res) return undefined;
  if (res === true) return { externalId: normalise(url), url: url.href };
  if (typeof res === "string") return { externalId: res, url: url.href };
  return { externalId: res.externalId, url: res.url ?? url.href };
}

async function withTimeout<T>(fn: () => Promise<T> | T, label: string, propagateErrors = false): Promise<T | undefined> {
  let timer: Timer | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(reject, claimWait.ms, new Error(`no answer in ${claimWait.ms} ms`))));
  try {
    return await Promise.race([Promise.resolve().then(fn), late]);
  } catch (e) {
    if (propagateErrors) throw e;
    console.warn(`${label}: ${e}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Read an item from a plugin using read() (new API) or fromUrl() (legacy compat). */
async function readWithPlugin(
  plugin: Plugin<any>,
  url: URL,
  getPage: () => Promise<LinkMeta>,
  propagateErrors = false,
): Promise<Item | undefined> {
  let loadedPage: LinkMeta | undefined;
  const loadPage = async () => (loadedPage ??= await getPage());
  const ctx = createPublicContext(url, loadPage);
  const item = await withTimeout(
    async () => {
      if (plugin.read) return plugin.read(url, ctx);
      if (plugin.fromUrl) return plugin.fromUrl(url, await loadPage());
      return undefined;
    },
    `${plugin.id} could not read ${url}`,
    propagateErrors,
  );
  if (!item) return undefined;
  if (loadedPage?.video && !item.attachments?.some((a) => a.type === "video")) {
    item.attachments = [...(item.attachments ?? []), { type: "video", url: loadedPage.video }];
  }
  return normalizeItem(item);
}

/** Ask the owning plugin again, with the public page this handoff skipped. */
export async function readHandoff(b: Bookmark, plugin: Plugin<any>): Promise<Item | undefined> {
  const url = new URL(b.url);
  const details = (candidate: Bookmark) => plugin.previewDetails?.(candidate).catch(() => undefined);
  let loadedPage: LinkMeta | undefined;
  let pageError: unknown;
  const getPage = async () => {
    if (loadedPage) return loadedPage;
    if (pageError) throw pageError;
    try {
      loadedPage = await readMeta(url, true);
      return loadedPage;
    } catch (e) {
      pageError = e;
      throw e;
    }
  };

  let item: Item | undefined;
  try {
    item = await readWithPlugin(plugin, url, getPage, true);
  } catch (error) {
    if (error instanceof Error && error.name === "LocalNetwork") throw error;
    const patch = await details({ ...b, meta: {} });
    if (patch) {
      return normalizeItem({
        externalId: b.externalId, url: b.url, title: b.title, text: b.text, author: b.author,
        creator: b.creator, site: b.site, createdAt: b.createdAt, attachments: b.attachments,
        ...patch, meta: { ...b.meta, ...patch.meta },
      });
    }
    throw error;
  }
  if (!item) return;
  const page = loadedPage;
  const attachments = item.attachments ?? [];
  const fresh: Item = normalizeItem({
    ...item,
    title: item.title || page?.title,
    text: item.text || page?.description || "",
    attachments: page?.image && !attachments.some((a) => a.type === "image")
      ? [...attachments, { type: "image", url: page.image }] : attachments,
    site: item.site ?? (page ? { name: page.siteName, icon: page.favicon } : undefined),
    meta: { ...(page ? { siteName: page.siteName, favicon: page.favicon } : {}), ...item.meta },
  });
  if (!plugin.previewDetails) return fresh;
  const patch = await details({ ...b, ...fresh, attachments: fresh.attachments ?? [], meta: fresh.meta ?? {} });
  return normalizeItem({ ...fresh, ...patch, meta: { ...b.meta, ...fresh.meta, ...patch?.meta } });
}

// Signed-in reads of pasted links for two minutes, by plugin and link, so the save after a preview does not load the page again.
const reads = new Map<string, Item>();
const previews = new Map<string, Promise<Partial<Item> | undefined>>();

/**
 * What a pasted link would be stored as, and every platform plugin that claims it; stores nothing. The chosen claimant
 * (the first by default) reads it. Throws a readable error; a local-network link is only an error for a preview, a save keeps it unread.
 * quick skips the signed-in read (using a recent one if there is one); unread then says that read is still to be done.
 */
export async function resolveLink(href: string, access: Access | undefined, preview = false, choice?: string, quick = false, bulk?: { item: Handoff; plugins: Plugin<any>[] }): Promise<{ bookmark: Bookmark; claims: Plugin<any>[]; unread?: boolean }> {
  const url = httpUrl(href);
  if (!url) throw new Error(`Not an http(s) link: ${href}`);
  // web takes every link, so the others are asked first.
  const plugins = (bulk?.plugins ?? await loadPlugins()).sort((a, b) => Number(a.id === "web") - Number(b.id === "web"));
  const nonWeb = plugins.filter((p) => p.id !== "web");

  const bare: LinkMeta = { url: normalise(url), title: bulk?.item.title || url.hostname, siteName: url.hostname };
  let pagePromise: Promise<LinkMeta> | undefined;
  const readPage = () =>
    (pagePromise ??= bulk
      ? Promise.resolve(bare)
      : readMeta(url).catch((e) => {
          if (preview || e.name !== "LocalNetwork") throw e;
          return bare;
        }));

  const reader = (p: Plugin<any>) => (p.fetch ? store.accounts().find((a) => a.plugin === p.id && a.status !== "needs_auth") : undefined);
  const key = (p: Plugin<any>) => `${p.id} ${url.href}`;

  // Phase 1: Pure, synchronous URL matching (no network calls).
  const matched = new Map<Plugin<any>, { externalId: string; url: string }>();
  for (const p of nonWeb) {
    if (!p.match) continue;
    try {
      const m = normalizeMatch(p.match(url), url);
      if (m) matched.set(p, m);
    } catch (e) {
      console.warn(`${p.id}.match(${url}) failed: ${e}`);
    }
  }

  // Phase 2: Legacy fromUrl-only plugins (those without match/probe).
  const legacyPlugins = nonWeb.filter((p) => !p.match && !p.probe && p.fromUrl);
  const legacyItems = new Map<Plugin<any>, Item>();
  const pageFirst = !!bulk || !nonWeb.some((p) => reader(p) && (!quick || reads.has(key(p))));
  if (legacyPlugins.length) {
    const first = pageFirst && !bulk ? await readPage() : bare;
    await Promise.all(legacyPlugins.map(async (p) => {
      const item = await withTimeout(() => p.fromUrl!(url, first), `${p.id} could not claim ${url}`);
      if (item) {
        if (first.video && !item.attachments?.some((a) => a.type === "video")) {
          item.attachments = [...(item.attachments ?? []), { type: "video", url: first.video }];
        }
        legacyItems.set(p, normalizeItem(item));
      }
    }));
  }

  // Phase 3: Host-agnostic probe() plugins (Mastodon, Discourse, custom-domain Substack) — ONLY when no deterministic claim matched and not bulk.
  const probedItems = new Map<Plugin<any>, Item>();
  if (!bulk && matched.size === 0 && legacyItems.size === 0) {
    const probePlugins = nonWeb.filter((p) => p.probe && (choice === undefined || p.id === choice));
    if (probePlugins.length) {
      await Promise.all(probePlugins.map(async (p) => {
        const ctx = createPublicContext(url, readPage);
        const item = await withTimeout(() => p.probe!(url, ctx), `${p.id} probe ${url}`);
        if (item) probedItems.set(p, normalizeItem(item));
      }));
    }
  }

  const claims = nonWeb.filter((p) => matched.has(p) || legacyItems.has(p) || probedItems.has(p));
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
    if (item) return { bookmark: added(item, chosen, account.id, true), claims };
  }

  const webPlugin = plugins.find((p) => p.id === "web");
  for (const plugin of [chosen, webPlugin]) {
    if (!plugin) continue;
    let item: Item | undefined;
    if (bulk && matched.has(plugin)) {
      const m = matched.get(plugin)!;
      item = { externalId: m.externalId, url: m.url, title: bulk.item.title || url.hostname, text: "" };
    } else if (probedItems.has(plugin)) {
      item = probedItems.get(plugin);
    } else if (pageFirst && legacyItems.has(plugin)) {
      item = legacyItems.get(plugin);
    } else {
      item = await readWithPlugin(plugin, url, readPage, plugin.id === "web");
    }
    if (!item) continue;
    // Under the plugin's account when there is one, so the link merges with its synced copy.
    const accountId = store.accounts().find((a) => a.plugin === plugin.id)?.id ?? plugin.id;
    const saved = bulk && plugin.fetch ? { ...item, partial: true as const } : item;
    const bookmark = added(saved, plugin, accountId, !bulk && plugin.id === "web" && !!item.article, !!bulk);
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
export async function fileHandoff(item: Handoff, account: Pick<Account, "id" | "plugin" | "uid">, collection: string, plugins: Plugin<any>[]) {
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
