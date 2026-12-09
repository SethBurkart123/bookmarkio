import { tagSpelling } from "../../sync-server/tag-suggestions";
import { viewParams } from "../../sync-server/view-query";
import type { SmartView } from "../contracts";
import { suggestions } from "../retention";
import { exportLibrary } from "./export";
import { resolve, sep } from "node:path";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import ui from "../../ui/index.html";
import { DEFAULT_MEDIA_POLICY, Html, html, TAG_COLORS, type Access, type Account, type Bookmark, type Media, type Plugin, type SearchIndex, type SettingField, type Settings, type Sync, type TagStyle } from "../contracts";
import { enrichFirst } from "../enrich";
import { ADDED, fileHandoff, merge, readHandoff, reload, resolveLink, stillOurs } from "../links";
import { FILES, keepUpload, removeOrphanMedia } from "../media";
import { PORT, paths } from "../paths";
import { loadPlugin, loadPlugins, saveSettings, settingsOf, watchPlugins } from "../plugins";
import { addSource, install, refresh, removeSource, sources, uninstall } from "../sources";
import { encode as encodeReference, pages, routes } from "../pages";
import { deviceSyncRoutes } from "../device-sync/routes";
import { routes as connectionRoutes } from "../connections";
import { db, emit, store, subscribe } from "../store";
import { webView } from "./plugin-html";
import { mcp } from "./mcp";

export type Deps = { access: Access; media: Media; index: SearchIndex; sync: Sync };

const Policy = z.object({ enabled: z.boolean(), images: z.boolean(), videos: z.boolean(), other: z.boolean(), maxMb: z.number().min(0) });
const AccountPatch = z.object({ media: Policy.nullable().optional(), enabled: z.boolean().optional(), feedsOff: z.array(z.string()).optional(), full: z.boolean().optional(), label: z.string().max(80).optional() });
const Location = z.object({ location: z.string() });
export const Selection = { engines: z.array(z.string()).optional(), weights: z.record(z.string(), z.number().min(0).max(10)).optional(), reranker: z.string().nullable().optional() };
export const SettingValues = z.record(z.string(), z.union([z.boolean(), z.number(), z.string()]));
const TagPatch = z.object({ color: z.enum(TAG_COLORS).nullable().optional(), icon: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable().optional() });
const DAYS = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/;
const BookmarksQuery = z.object({
  q: z.string().optional(),
  plugin: z.string().optional(),
  collection: z.string().optional(),
  customCollection: z.string().optional(),
  status: z.enum(["inbox", "archive"]).optional(),
  tag: z.array(z.string()).optional(),
  scope: z.array(z.string()).optional(),
  notTag: z.array(z.string()).optional(),
  notScope: z.array(z.string()).optional(),
  url: z.string().optional(),
  author: z.string().optional(),
  authorHas: z.string().optional(),
  posted: z.string().regex(DAYS).optional(),
  saved: z.string().regex(DAYS).optional(),
  media: z.array(z.enum(["image", "video", "other"])).optional(),
  sort: z.enum(["posted", "saved", "title", "author"]).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).default(50).transform((n) => Math.min(n, 200)),
});

function bookmarkQuery(params: URLSearchParams) {
  const repeated = ["tag", "scope", "notTag", "notScope", "media"].map(key => [key, params.getAll(key)]);
  return parse(BookmarksQuery, { ...Object.fromEntries(params), ...Object.fromEntries(repeated) });
}

// What the UI and plugins show from saved media; SVG can run script, so it is not here. PDFs open in the browser's own viewer.
const PASSIVE = /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm)|application\/pdf|text\/plain)(;|$)/;

const MAX_FILE = 200 * 1024 * 1024;
const MAX_TEXT = 200_000; // characters of an uploaded file's text kept for search

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function badRequest(e: unknown): never {
  throw new HTTPException(400, { message: message(e) });
}

function account(id: string) {
  const a = store.account(id);
  if (!a) throw new HTTPException(404, { message: `Unknown account: ${id}` });
  return a;
}

function bookmark(id: string) {
  const b = store.bookmark(id);
  if (!b) throw new HTTPException(404, { message: `Unknown bookmark: ${id}` });
  return b;
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HTTPException(400, { message: z.prettifyError(result.error) });
  return result.data;
}

export const body = <T>(c: Context, schema: z.ZodType<T>) => c.req.json().then((v) => parse(schema, v), () => parse(schema, undefined));

/** Throws for an unknown plugin or one with nothing to sign in to. */
async function loginUrl(plugin: string) {
  const { loginUrl } = await loadPlugin(plugin);
  if (!loginUrl) throw new Error(`${plugin} has nothing to sign in to`);
  return loginUrl;
}

/** Signs in, then syncs. Never rejects: a failure becomes the account's lastError. */
export async function signIn(deps: Deps, id: string) {
  const started = store.account(id);
  if (!started) return;
  try {
    await deps.access.signIn(started.profile, await loginUrl(started.plugin));
    if (!stillOurs(started)) return; // deleted or replaced while the window was open
    store.updateAccount(id, { status: "idle" });
    await deps.sync.run(id);
  } catch (e) {
    if (stillOurs(started)) store.updateAccount(id, { lastError: message(e) });
  }
}

function tagEditor() {
  const known = [...store.tagCounts().map((t) => t.name), ...Object.keys(store.setting<Record<string, TagStyle>>("tags", {}))];
  const spell = tagSpelling(known);
  return (b: Bookmark, patch: { tags?: string[]; addTags?: string[]; removeTags?: string[] }) => {
    const drop = new Set(patch.removeTags?.map(spell));
    const tags = [...(patch.tags ?? b.tags), ...(patch.addTags ?? [])].map(spell);
    b.tags = [...new Set(tags)].filter(t => t && !drop.has(t));
  };
}

export async function edit(deps: Deps, id: string, patch: { tags?: string[]; addTags?: string[]; removeTags?: string[]; note?: string; expectedNote?: string }) {
  const b = db.transaction(() => {
    const b = bookmark(id);
    if (patch.expectedNote !== undefined && patch.expectedNote !== (b.note ?? ""))
      throw new HTTPException(409, { message: "Bookmark note changed since this edit started" });
    if (patch.tags || patch.addTags || patch.removeTags) tagEditor()(b, patch);
    if (patch.note === "") delete b.note;
    else if (patch.note !== undefined) b.note = patch.note;
    store.saveBookmark(b);
    return b;
  }).immediate();
  void deps.index.upsert(b); // The edit is durable. Search engines process the queued update independently.
  return b;
}

/** A pasted link's bookmark; a bad or unreachable link is the caller's error. */
const link = (deps: Deps, url: string, preview = false, plugin?: string, quick?: boolean) => resolveLink(url, deps.access, preview, plugin, quick).catch(badRequest);

const loadingFullPosts = new Set<string>();

/**
 * Saves a pasted link (REST and MCP) like a synced item; an already saved link gains the tags (and note) and the Added collection.
 * Never waits on a signed-in read: without a recent one from a preview, the public page is saved and the read completes it in the background.
 */
export async function add(deps: Deps, input: { url: string; plugin?: string; tags?: string[]; note?: string; collections?: string[] }, editExisting = true) {
  const { bookmark: b, unread } = await link(deps, input.url, false, input.plugin, true);
  // A caller that may only save new links leaves one already saved as it was.
  if (!editExisting && store.has(b.id)) return store.bookmark(b.id)!;
  b.collections = [...new Set([...b.collections, ...(input.collections ?? [])])];
  store.saveBookmark(b);
  void deps.media.save(b);
  const saved = await edit(deps, b.id, { addTags: input.tags, note: input.note });
  if (unread && !loadingFullPosts.has(b.id)) {
    loadingFullPosts.add(b.id);
    void refreshBookmark(deps, b.id)
      .catch((e) => console.warn(`${b.plugin} could not read ${b.url}: ${message(e)}`))
      .finally(() => {
        loadingFullPosts.delete(b.id);
        emit({ type: "bookmark", id: b.id, accountId: b.accountId });
      });
  }
  return saved;
}

/** Saves an uploaded file as a bookmark in Added (REST and MCP); the same bytes come back as the stored bookmark. */
export async function addFile(deps: Deps, file: Blob, name: string) {
  if (file.size > MAX_FILE) throw new HTTPException(413, { message: `${name} is over ${MAX_FILE / 1024 / 1024} MB` });
  const { sha, path } = await keepUpload(file, name);
  const stored = store.bookmark(`${FILES}:${sha}`);
  if (stored) return stored;
  const text = file.type.startsWith("text/") || /\.(md|markdown|txt)$/i.test(name) ? (await file.text()).slice(0, MAX_TEXT) : "";
  const kind = PASSIVE.test(file.type) ? file.type.split("/")[0] : undefined; // an SVG is a download, not an image
  const type = kind === "image" || kind === "video" ? kind : "other";
  const b: Bookmark = {
    id: `${FILES}:${sha}`, accountId: FILES, plugin: FILES, externalId: sha, url: `/media/${path}`, title: name, text,
    savedAt: new Date().toISOString(), attachments: [{ type, url: `/media/${path}`, path, bytes: file.size }],
    meta: { name, type: file.type, bytes: file.size }, collections: [ADDED], tags: [],
  };
  store.saveBookmark(b);
  await deps.index.upsert(b);
  return b;
}

/** Re-reads a stored post through its plugin's fetch and merges it in (REST and MCP); returns the detail view. */
export async function refreshBookmark(deps: Deps, id: string, opts?: { replies?: boolean }) {
  const stored = bookmark(id);
  const plugin = await loadPlugin(stored.plugin);
  if (!plugin.fetch && plugin.fromUrl) {
    const item = await readHandoff(stored, plugin).catch(e => { throw new HTTPException(502, { message: message(e) }); });
    if (!item) throw new HTTPException(502, { message: "Could not read the page" });
    const updated = merge(bookmark(id), item);
    store.saveBookmark(updated);
    void deps.media.save(updated);
    await deps.index.upsert(updated);
    return (await render([updated], "detail"))[0]!;
  }
  const owner = store.account(stored.accountId);
  if (!plugin.fetch || !owner) throw new HTTPException(400, { message: `${plugin.name} cannot reload single posts` });
  const signedOut = new HTTPException(409, { message: `${plugin.name} is signed out` });
  if (owner.status === "needs_auth") throw signedOut;
  const b = await reload(deps, plugin, owner, stored, opts).catch((e) => {
    throw e instanceof Error && e.name === "NeedsAuth" ? signedOut : e;
  });
  if (!b) throw new HTTPException(404, { message: "This post is no longer available" });
  return (await render([b], "detail"))[0]!;
}

/** Saves the settings of a platform, search engine or reranker by id (REST and MCP); an engine whose `reindex` field changed rebuilds its index in the background. */
export async function saveSettingsOf(deps: Deps, id: string, values: Settings) {
  const { engines, rerankers } = await deps.index.state();
  const declares = (p: { id: string; settings?: SettingField[] }) => p.id === id && p.settings;
  const engine = engines.find(declares);
  const thing = engine ?? rerankers.find(declares) ?? (await loadPlugins()).find(declares);
  if (!thing) throw new HTTPException(404, { message: `No plugin with settings: ${id}` });
  const before = settingsOf(thing);
  let after: Settings;
  try {
    after = saveSettings(thing, values);
  } catch (e) {
    badRequest(e);
  }
  if (engine?.settings!.some((f) => f.reindex && before[f.key] !== after[f.key])) void deps.index.reindex(id);
  return after;
}

/**
 * Creates an account for the plugin and opens its sign-in window; returns before the user has signed in.
 * With profile, the account joins that existing sign-in (one Google login covers YouTube and the rest); without, it gets a new one.
 */
export async function connect(deps: Deps, plugin: string, profile?: string) {
  const platform = await loadPlugin(plugin).catch(badRequest);
  if (!platform.loginUrl) {
    if (!platform.sync || platform.available?.() === false) throw new HTTPException(400, { message: `No local data available for ${plugin}` });
    const existing = store.account(plugin);
    if (existing) return existing;
    const account: Account = { id: plugin, plugin, profile: plugin, uid: crypto.randomUUID(), enabled: true, status: "idle" };
    store.saveAccount(account);
    void deps.sync.run(plugin);
    return account;
  }
  let id = plugin;
  for (let n = 2; store.account(id); n++) id = `${plugin}-${n}`;
  const used = store.accounts();
  if (profile === undefined) {
    profile = "default";
    for (let n = 2; used.some((a) => a.profile === profile); n++) profile = `default-${n}`;
  } else if (!used.some((a) => a.profile === profile)) throw new HTTPException(400, { message: `No sign-in named ${profile}` });
  // Two accounts of one plugin in one profile would share one platform login.
  else if (used.some((a) => a.plugin === plugin && a.profile === profile)) throw new HTTPException(400, { message: `${plugin} already uses that sign-in` });
  const created: Account = { id, plugin, profile, status: "needs_auth", enabled: true, uid: crypto.randomUUID() };
  store.saveAccount(created);
  void signIn(deps, id);
  return created;
}

export function resume(deps: Deps, id: string) {
  store.updateAccount(id, { status: "idle", lastError: undefined });
  void deps.sync.run(id);
}

/** One bad plugin must not break the feed, so a missing plugin or a throwing render falls back to escaped text. */
async function render(bookmarks: Bookmark[], view: "card" | "detail") {
  const plugins = new Map<string, Plugin | undefined>();
  for (const b of bookmarks)
    if (!plugins.has(b.plugin)) plugins.set(b.plugin, await loadPlugin(b.plugin).catch(() => undefined));
  return bookmarks.map((b) => {
    const plugin = plugins.get(b.plugin);
    let body: string;
    try {
      const rendered = plugin!.render(b.plugin === "youtube" && b.transcript?.length ? { ...b, transcript: undefined } : b, view);
      const markup = typeof rendered === "string" ? new Html(rendered) : rendered;
      body = String(markup instanceof Html ? markup : webView(markup));
    } catch {
      body = String(html`${b.title && html`<h3>${b.title}</h3>`}<p>${b.text}</p>`);
    }
    return { ...b, html: body, ...(view === "card" && { article: undefined, pdf: undefined }), memberships: view === "detail" ? store.memberships(b.id) : undefined };
  });
}

export function serve(deps: Deps, port = PORT) {
  const app = new Hono();

  // The companion extension (extension/), its id pinned by the manifest key; any other extension's origin stays out.
  const EXTENSION = "chrome-extension://dihoimbggeggklbfncdidllenhhdlkhj";
  // write_plugin over MCP is code execution, so only same-machine, same-origin callers get in (blocks DNS rebinding and cross-site requests).
  app.use(async (c, next) => {
    const host = c.req.header("host");
    const origin = c.req.header("origin");
    if (host !== `127.0.0.1:${server.port}` && host !== `localhost:${server.port}`) return c.json({ error: "Forbidden host" }, 403);
    // The extension saves, tags and files bookmarks; it never needs MCP, plugins or accounts.
    const { method, path } = c.req;
    const extension = origin === EXTENSION && (
      (method === "GET" && ["/api/facets", "/api/collections", "/api/bookmarks"].includes(path)) ||
      (method === "POST" && (path === "/api/bookmarks" || path === "/api/bookmarks/bulk" || /^\/api\/bookmarks\/[^/]+\/clips$/.test(path))) ||
      (method === "PATCH" && /^\/api\/bookmarks\/[^/]+$/.test(path))
    );
    if (origin !== undefined && origin !== `http://${host}` && !extension) return c.json({ error: "Forbidden origin" }, 403);
    await next();
  });

  app.onError((e, c) => c.json({ error: message(e) }, e instanceof HTTPException ? e.status : 500));
  app.notFound((c) => c.json({ error: "Not found" }, 404));

  app.get("/api/export", () => exportLibrary());
  app.get("/api/runtime", c => c.json({ hosted: false }));
  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      await stream.write(": connected\n\n"); // sends the headers now, so clients see the stream open
      const unsubscribe = subscribe((e) => void stream.writeSSE({ data: JSON.stringify(e) }));
      await new Promise<void>((done) => stream.onAbort(done));
      unsubscribe();
    }),
  );

  app.get("/plugins.css", async (c) => {
    const css = (await loadPlugins()).filter(p => p.css).map(p =>
      `@scope ([data-plugin=${JSON.stringify(p.id)}]) {\n${p.css!.replace(/\.plugin-body\b/g, ":scope")}\n}`).join("\n");
    return c.body(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  });

  app.get("/media/*", async (c) => {
    const root = resolve(paths.media);
    const file = resolve(root, decodeURIComponent(new URL(c.req.url).pathname.slice("/media/".length)));
    if (!file.startsWith(root + sep)) return c.json({ error: "Forbidden path" }, 403);
    const blob = Bun.file(file);
    if (!(await blob.exists())) return c.json({ error: "Not found" }, 404);
    // A saved page chose this file, so it must never run as a page on our origin: passive media inline, anything else a download.
    const headers = new Headers({ "Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff" });
    if (blob.type.startsWith("image/") && PASSIVE.test(blob.type)) {
      const version = `"${blob.size.toString(16)}-${blob.lastModified.toString(16)}"`;
      headers.set("ETag", `W/${version}`);
      headers.set("Last-Modified", new Date(blob.lastModified).toUTCString());
      headers.set("Cache-Control", "private, no-cache");
      const matches = c.req.header("If-None-Match")?.split(",").some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === version);
      if (matches) return new Response(null, { status: 304, headers });
    }
    if (!PASSIVE.test(blob.type)) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", "attachment");
    }
    return new Response(blob, { headers }); // Bun answers Range requests for file bodies itself
  });

  app.get("/api/plugins", async (c) =>
    c.json((await loadPlugins()).map((p) => ({ id: p.id, name: p.name, loginUrl: p.loginUrl, site: p.site, full: p.full, canFetch: !!p.fetch, canRefreshPublic: p.fromUrl && !p.fetch ? true : undefined, canSync: !!p.sync, canImport: !!p.importFile, browser: p.browser, available: p.available?.() ?? true, settings: p.settings, values: p.settings && settingsOf(p) }))),
  );
  app.put("/api/plugins/:id/settings", async (c) => c.json(await saveSettingsOf(deps, c.req.param("id"), await body(c, SettingValues))));

  app.get("/api/search", async (c) => c.json(await deps.index.state()));
  app.put("/api/search", async (c) => {
    const change = await body(c, z.object(Selection));
    return c.json(await deps.index.set(change).catch(badRequest));
  });
  app.post("/api/search/reindex", async (c) => {
    void deps.index.reindex((await body(c, z.object({ engine: z.string().optional() }))).engine);
    return c.json({});
  });
  app.post("/api/search/cancel", async (c) => {
    deps.index.cancel((await body(c, z.object({ engine: z.string() }))).engine);
    return c.json({});
  });

  app.post("/api/search/models", async (c) => {
    const { id } = await body(c, z.object({ id: z.string() }));
    try {
      deps.index.useModel(id);
    } catch (e) {
      badRequest(e);
    }
    return c.json({});
  });
  app.delete("/api/search/models", async (c) => {
    const { id } = await body(c, z.object({ id: z.string() }));
    try {
      deps.index.removeModel(id);
    } catch (e) {
      badRequest(e);
    }
    return c.json({});
  });

  app.get("/api/sources", async (c) => c.json(await sources()));
  app.post("/api/sources", async (c) => c.json(await addSource((await body(c, Location)).location)));
  app.delete("/api/sources", async (c) => {
    removeSource((await body(c, Location)).location);
    return c.json({});
  });
  app.post("/api/sources/refresh", async (c) => c.json(await refresh()));

  app.post("/api/plugins/install", async (c) => {
    const { location, id } = await body(c, z.object({ location: z.string(), id: z.string() }));
    return c.json(install(location, id));
  });
  app.delete("/api/plugins/:id", (c) => {
    uninstall(c.req.param("id"));
    return c.json({});
  });

  app.get("/api/accounts", (c) => c.json(store.listAccounts()));

  app.post("/api/import", async (c) => {
    const form = await c.req.parseBody();
    const source = typeof form.account === "string" ? account(form.account) : { id: "web", plugin: "web" };
    const plugin = await loadPlugin(source.plugin);
    if (!plugin.importFile || !(form.file instanceof File)) throw new HTTPException(400, { message: "Expected a supported bookmarks file" });
    if (form.file.size > 50 * 1024 * 1024) throw new HTTPException(413, { message: "File exceeds 50 MB" });
    const plugins = await loadPlugins();
    let added = 0, existing = 0;
    for await (const item of plugin.importFile(form.file.name, form.file)) {
      const result = await fileHandoff(item, source, "Imported", plugins);
      if (result.fresh) { added++; await deps.index.upsert(result.bookmark); }
      else existing++;
    }
    return c.json({ added, existing });
  });

  app.post("/api/accounts", async (c) => {
    const { plugin, profile } = await body(c, z.object({ plugin: z.string(), profile: z.string().optional() }));
    return c.json(await connect(deps, plugin, profile));
  });

  app.patch("/api/accounts/:id", async (c) => {
    const before = account(c.req.param("id"));
    const { media, label, ...switches } = await body(c, AccountPatch);
    // A key left out stays as it is; media null and label "" remove theirs (updateAccount drops undefined keys).
    const after = store.updateAccount(before.id, {
      ...switches,
      ...(media !== undefined && { media: media ?? undefined }),
      ...(label !== undefined && { label: label.trim() || undefined }),
    });
    if (before.enabled && switches.enabled === false) deps.sync.cancel(before.id);
    return c.json(after);
  });

  app.delete("/api/accounts/:id", async (c) => {
    const { id, profile } = account(c.req.param("id"));
    const bookmarks = store.deleteAccount(id); // a running sync of this account stops at its next item
    await Promise.all(bookmarks.map((b) => deps.index.remove(b.id)));
    // The profile goes with its last account; until then it holds the other accounts' sessions.
    if (!store.accounts().some((a) => a.profile === profile)) await deps.access.deleteProfile(profile);
    await removeOrphanMedia(id, bookmarks);
    return c.json({});
  });

  app.post("/api/accounts/:id/signin", (c) => {
    void signIn(deps, account(c.req.param("id")).id);
    return c.json({});
  });

  app.post("/api/accounts/:id/sync", (c) => {
    const a = account(c.req.param("id"));
    const { mode, feed } = parse(z.object({ mode: z.literal("complete").optional(), feed: z.string().min(1).optional() }), c.req.query());
    if (feed && (!mode || !a.feeds?.some(f => f.id === feed) || a.feedsOff?.includes(feed)))
      throw new HTTPException(400, { message: "Choose an enabled feed for a complete sync" });
    void deps.sync.run(a.id, mode ? { feed } : undefined);
    return c.json({});
  });

  app.post("/api/accounts/:id/cancel", (c) => {
    deps.sync.cancel(account(c.req.param("id")).id);
    return c.json({});
  });

  app.post("/api/accounts/:id/resume", (c) => {
    resume(deps, account(c.req.param("id")).id);
    return c.json({});
  });

  const collectionName = z.object({ name: z.string().trim().min(1).max(256) });
  type ViewRow = Omit<SmartView, "count">;
  const counted = async (row: ViewRow) => {
    const { q, ...where } = bookmarkQuery(viewParams(row.query));
    const ids = q ? (await deps.index.search(q, 200)).map(hit => hit.id) : undefined;
    return { ...row, count: store.count({ ...where, ids }) };
  };
  app.get("/api/views", async c => c.json(await Promise.all(db.query<ViewRow, []>(
    "SELECT * FROM smart_views ORDER BY name COLLATE NOCASE,id").all().map(counted))));
  app.post("/api/views", async c => {
    const { name, query } = await body(c, collectionName.extend({ query: z.string().max(8192) }));
    const view = await counted({ id: crypto.randomUUID(), name, query });
    db.query("INSERT INTO smart_views VALUES (?,?,?)").run(view.id, name, query);
    emit({ type: "views" });
    return c.json(view);
  });
  app.patch("/api/views/:id", async c => {
    const { name } = await body(c, collectionName);
    const row = db.query<ViewRow, [string,string]>("UPDATE smart_views SET name=? WHERE id=? RETURNING *").get(name, c.req.param("id"));
    if (!row) throw new HTTPException(404, { message: "Unknown view" });
    emit({ type: "views" });
    return c.json(await counted(row));
  });
  app.delete("/api/views/:id", c => {
    if (!db.query("DELETE FROM smart_views WHERE id=?").run(c.req.param("id")).changes)
      throw new HTTPException(404, { message: "Unknown view" });
    emit({ type: "views" });
    return c.json({});
  });
  const requireCollection = (id: string) => {
    if (!db.query("SELECT 1 FROM custom_collections WHERE id=?").get(id))
      throw new HTTPException(404, { message: "Unknown collection" });
  };
  app.get("/api/collections", c => c.json(store.customCollections()));
  app.post("/api/collections", async c => {
    const { name } = await body(c, collectionName);
    const id = crypto.randomUUID();
    db.query("INSERT INTO custom_collections VALUES (?,?)").run(id, name);
    emit({ type: "collections" });
    return c.json({ id, name, count: 0 });
  });
  app.patch("/api/collections/:id", async c => {
    const { name } = await body(c, collectionName);
    const id = c.req.param("id");
    requireCollection(id);
    db.query("UPDATE custom_collections SET name=? WHERE id=?").run(name, id);
    emit({ type: "collections" });
    return c.json({ id, name, count: store.count({ customCollection: id }) });
  });
  app.delete("/api/collections/:id", c => {
    const id = c.req.param("id");
    requireCollection(id);
    db.transaction(() => {
      for (const b of store.bookmarks({ customCollection: id })) {
        b.customCollections = b.customCollections!.filter(member => member !== id);
        store.saveBookmark(b);
      }
      db.query("DELETE FROM custom_collections WHERE id=?").run(id);
    }).immediate();
    emit({ type: "collections" });
    return c.json({});
  });

  const bulkSchema = z.object({
    ids: z.array(z.string().min(1)).min(1), addCollection: z.string().min(1).optional(),
    removeCollection: z.string().min(1).optional(), archived: z.boolean().optional(),
    addTags: z.array(z.string()).optional(), removeTags: z.array(z.string()).optional(), delete: z.boolean().optional(),
  }).strict().refine(p => p.delete || p.archived !== undefined || p.addCollection || p.removeCollection || p.addTags?.length || p.removeTags?.length, "Missing bookmark action");
  const bulkEdit = async (patch: z.infer<typeof bulkSchema>) => {
    const items = db.transaction(() => {
      if (patch.addCollection) requireCollection(patch.addCollection);
      if (patch.removeCollection) requireCollection(patch.removeCollection);
      const items = [...new Set(patch.ids)].map(bookmark);
      const tags = patch.addTags || patch.removeTags ? tagEditor() : undefined;
      for (const b of items) {
        if (patch.delete) {
          store.deleteBookmark(b);
          continue;
        }
        if (patch.addCollection || patch.removeCollection) {
          const collections = new Set(b.customCollections);
          if (patch.removeCollection) collections.delete(patch.removeCollection);
          if (patch.addCollection) collections.add(patch.addCollection);
          b.customCollections = [...collections];
        }
        if (patch.archived !== undefined) b.archived = patch.archived;
        tags?.(b, patch);
        store.saveBookmark(b);
      }
      return items;
    }).immediate();
    for (const b of items) {
      if (patch.delete) {
        emit({ type: "bookmark", id: b.id, accountId: b.accountId });
        await deps.index.remove(b.id);
      } else if (patch.addTags || patch.removeTags) void deps.index.upsert(b);
    }
    return { count: items.length };
  };
  app.get("/api/auto-tags", async c => c.json(await suggestions(deps.index)));
  app.post("/api/auto-tags", async c => {
    const input = await body(c, z.object({ suggestions: z.array(z.object({id: z.string(), tag: z.string().min(1)})).max(100) }));
    const known = new Set([...store.tagCounts().map(t => t.name), ...Object.keys(store.setting("tags", {}))]);
    const changed = db.transaction(() => input.suggestions.flatMap(({id,tag}) => {
      const b = store.bookmark(id);
      if (!b || b.tags.length || !known.has(tag)) return [];
      b.tags = [tag];
      store.saveBookmark(b);
      return [b];
    })).immediate();
    await Promise.all(changed.map(b => deps.index.upsert(b)));
    return c.json({ applied: changed.length });
  });
  app.post("/api/bookmarks/bulk", async c => {
    const patch = await body(c, bulkSchema);
    if (c.req.header("origin") === EXTENSION && (patch.ids.length !== 1 || !(patch.addCollection || patch.removeCollection) || Object.keys(patch).length !== 2))
      throw new HTTPException(403, { message: "The extension can only file one bookmark" });
    return c.json(await bulkEdit(patch));
  });
  app.delete("/api/bookmarks/:id", async c => {
    await bulkEdit({ ids: [c.req.param("id")], delete: true });
    return c.json({});
  });

  app.get("/api/bookmarks", async (c) => {
    const { q, offset, limit, ...where } = bookmarkQuery(new URL(c.req.url).searchParams);
    const hits = q ? await deps.index.search(q, 200) : undefined;
    const ids = hits?.map(h => h.id);
    const bookmarks = store.bookmarks({ ids, ...where, offset, limit });
    const lastPage = bookmarks.length < limit && (offset === 0 || bookmarks.length > 0);
    c.header("X-Total-Count", String(lastPage ? offset + bookmarks.length : store.count({ ids, ...where })));
    const cards = await render(bookmarks, "card");
    if (!hits) return c.json(cards);
    const moments = new Map(hits.map(h => [h.id, h.moments]));
    return c.json(cards.map(card => ({ ...card, moments: moments.get(card.id) })));
  });

  app.get("/api/creators", (c) => {
    const { q, limit } = parse(z.object({ q: z.string().default(""), limit: z.coerce.number().int().min(1).max(50).default(8) }), c.req.query());
    return c.json(store.creators(q, limit));
  });

  app.get("/api/bookmarks/:id", async (c) => {
    if (c.req.query("view") !== "card") enrichFirst(c.req.param("id"));
    const b = bookmark(c.req.param("id"));
    const loadingFullPost = loadingFullPosts.has(b.id) || undefined;
    const [rendered] = await render([b], c.req.query("view") === "card" ? "card" : "detail");
    return c.json({ ...rendered, loadingFullPost });
  });

  app.patch("/api/bookmarks/:id", async (c) => {
    const tags = z.array(z.string()).optional();
    const patch = await body(c, z.object({ tags, addTags: tags, removeTags: tags, note: z.string().optional(), expectedNote: z.string().optional() }));
    return c.json(await edit(deps, c.req.param("id"), patch));
  });

  app.post("/api/bookmarks/:id/clips", async (c) => {
    const { text, seconds, destination } = await body(c, z.object({
      text: z.string().trim().min(1),
      seconds: z.number().nonnegative().optional(),
      destination: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("bookmark") }),
        z.object({ kind: z.literal("page"), id: z.string().min(1) }),
        z.object({ kind: z.literal("new"), title: z.string().max(500) }),
      ]),
    }));
    const extension = c.req.header("origin") === EXTENSION;
    if (extension && destination.kind !== "bookmark") throw new HTTPException(403, { message: "The extension can only clip to the bookmark note" });
    const result = db.transaction(() => {
      const b = bookmark(c.req.param("id"));
      let citation = `[[bookmark:${encodeReference(b.id)}]]`;
      if (seconds !== undefined) {
        const t = Math.floor(seconds);
        const label = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
        const url = URL.parse(b.url);
        if (url && ["http:", "https:"].includes(url.protocol)) {
          if (b.plugin === "youtube") url.searchParams.set("t", String(t));
          else url.hash = `t=${t}`;
          citation += ` [${label}](${url.href.replace(/[()]/g, c => c === "(" ? "%28" : "%29")})`;
        } else citation += ` ${label}`;
      }
      const clip = `${text.replace(/\r\n?/g, "\n").replace(/^/gm, "> ")}\n\n${citation}`;
      const append = (current: string) => current ? `${current}\n\n${clip}` : clip;
      if (destination.kind === "new") return { page: pages.create({ title: destination.title, markdown: clip }) };
      if (destination.kind === "page") {
        const page = pages.get(destination.id);
        return { page: pages.update(page.id, { markdown: append(page.markdown) }) };
      }
      if (extension && ("\n\n" + (b.note ?? "") + "\n\n").includes("\n\n" + clip + "\n\n")) return { bookmark: b };
      b.note = append(b.note ?? "");
      store.saveBookmark(b);
      return { bookmark: b };
    }).immediate();
    if (result.bookmark) {
      try {
        await deps.index.upsert(result.bookmark);
      } catch (e) {
        console.warn(`Could not index saved clip on ${result.bookmark.id}: ${message(e)}`);
      }
    }
    return c.json(result);
  });

  app.post("/api/bookmarks/preview", async (c) => {
    const { url, plugin, quick } = await body(c, z.object({ url: z.string(), plugin: z.string().optional(), quick: z.boolean().optional() }));
    const { bookmark, claims, unread } = await link(deps, url, true, plugin, quick);
    const [rendered] = await render([bookmark], "detail");
    return c.json({ ...rendered, needsAuthenticatedPreview: unread || undefined, claims: claims.length > 1 ? claims.map(({ id, name, loginUrl, site }) => ({ id, name, loginUrl, site })) : undefined });
  });

  app.post("/api/bookmarks/:id/media", async (c) => {
    const id = c.req.param("id");
    const { index } = await body(c, z.object({ index: z.number().int().min(0) }));
    const one = () => deps.media.saveOne(bookmark(id), index);
    // A video URL can expire (X): read the post again once when the plugin can, then retry.
    const saved = await one().catch((first) =>
      refreshBookmark(deps, id).then(one).catch(() => {
        throw new HTTPException(502, { message: `Can't load this video: ${message(first)}` });
      }),
    );
    return c.json(saved);
  });

  app.post("/api/bookmarks/:id/refresh", async (c) => {
    const opts = await body(c, z.object({ replies: z.boolean().optional() }).optional());
    return c.json(await refreshBookmark(deps, c.req.param("id"), opts));
  });

  app.post("/api/bookmarks", async (c) => {
    return c.json(await add(deps, await body(c, z.object({ url: z.string(), plugin: z.string().optional(), tags: z.array(z.string()).optional(), note: z.string().optional(), collections: z.array(z.string()).optional() }))));
  });

  app.post("/api/files", async (c) => {
    const files = (await c.req.parseBody({ all: true })).file;
    const list = (Array.isArray(files) ? files : [files]).filter((f) => f instanceof File);
    if (!list.length) throw new HTTPException(400, { message: "No file" });
    const saved = [];
    for (const f of list) saved.push(await addFile(deps, f, f.name));
    return c.json(saved);
  });

  app.get("/api/facets", async (c) => {
    const names = new Map((await loadPlugins()).map((p) => [p.id, p.name]));
    const styles = store.setting<Record<string, TagStyle>>("tags", {});
    const { plugins, tags } = store.facets();
    // A styled tag outlives its last post (count 0), so the picker can still reach it.
    const unused = Object.entries(styles).filter(([name, s]) => (s.color || s.icon) && !tags.some((t) => t.name === name));
    return c.json({
      plugins: plugins.map((p) => ({ ...p, name: names.get(p.id) ?? p.id })),
      tags: [...tags.map((t) => ({ ...t, ...styles[t.name] })), ...unused.map(([name, s]) => ({ name, count: 0, ...s }))],
    });
  });

  function changeTag(name: string, next?: string) {
    const changed = db.transaction(() => {
      const styles = store.setting<Record<string, TagStyle>>("tags", {});
      const known = [...new Set([...store.tagCounts().map(t => t.name), ...Object.keys(styles)])];
      const previous = known.filter(t => t.toLowerCase() === name.toLowerCase());
      if (!previous.length) throw new HTTPException(404, { message: "Unknown tag" });
      if (next && known.some(t => !previous.includes(t) && t.toLowerCase() === next.toLowerCase()))
        throw new HTTPException(409, { message: "A tag with that name already exists" });
      if (previous.length === 1 && previous[0] === next) return [];
      const edits = new Map<string, Bookmark>();
      for (const old of previous) {
        for (const post of store.bookmarks({ tag: old })) edits.set(post.id, post);
        if (next && Object.hasOwn(styles, old)) Object.defineProperty(styles, next, { value: styles[old], enumerable: true, configurable: true, writable: true });
        if (old !== next) {
          delete styles[old];
          store.markTagDeleted(old);
        }
      }
      store.setSetting("tags", styles);
      for (const post of edits.values()) {
        post.tags = [...new Set(post.tags.flatMap(t => previous.includes(t) ? next ? [next] : [] : [t]))];
        store.saveBookmark(post);
      }
      return [...edits.values()];
    }).immediate();
    for (const b of changed) void deps.index.upsert(b);
    emit({ type: "tags" });
  }

  app.patch("/api/tags/:id", async c => {
    const { name } = await body(c, z.object({name: z.string().trim().min(1).max(256)}));
    changeTag(c.req.param("id"), name);
    return c.json({});
  });
  app.delete("/api/tags/:name", c => {
    changeTag(c.req.param("name"));
    return c.json({});
  });

  app.put("/api/tags/:name", async (c) => {
    const name = c.req.param("name");
    const styles = store.setting<Record<string, TagStyle>>("tags", {});
    const style: Record<string, unknown> = { ...styles[name], ...(await body(c, TagPatch)) };
    for (const key in style) if (style[key] === null) delete style[key];
    store.setSetting("tags", { ...styles, [name]: style });
    return c.json({});
  });

  app.get("/api/media/policy", (c) => c.json(store.setting("media", DEFAULT_MEDIA_POLICY)));

  app.put("/api/media/policy", async (c) => {
    const policy = await body(c, Policy);
    store.setSetting("media", policy);
    return c.json(policy);
  });

  app.get("/api/media/usage", async (c) => {
    const accounts = await deps.media.usage();
    const total = Object.values(accounts).reduce((sum, n) => sum + n, 0);
    return c.json({ total, accounts });
  });

  app.delete("/api/media", async (c) => {
    await deps.media.delete(c.req.query("account") || undefined);
    return c.json({});
  });

  app.post("/api/shutdown", (c) => {
    setTimeout(() => process.kill(process.pid, "SIGTERM"), 100); // lets the response flush first; main.ts closes the browsers
    return c.json({});
  });

  routes(app);
  connectionRoutes(app);
  const stopDevices = deviceSyncRoutes(app, deps.index);

  app.post("/mcp", (c) => mcp(deps, c.req.raw));
  // Stateless: no standalone SSE stream (GET) and no sessions to end (DELETE).
  app.on(["GET", "DELETE"], "/mcp", (c) => c.json({ error: "Method not allowed" }, 405));

  // idleTimeout 0: SSE streams and long MCP calls (capture, test_sync) stay open.
  // Dev mode re-bundles the UI from source on reload; hmr off because its inline script is blocked by the UI's CSP.
  // Bun's HTML route takes no headers, so "/" fetches it from a path no other page can guess and adds the anti-framing ones.
  const shell = `/${crypto.randomUUID()}`;
  const index = async (): Promise<Response> => {
    const res = await fetch(new URL(shell, server.url));
    const page = new Response(res.body, res);
    page.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    page.headers.set("X-Frame-Options", "DENY");
    return page;
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, development: process.env.NODE_ENV !== "production" && { hmr: false }, maxRequestBodySize: 5 * MAX_FILE, routes: { [shell]: ui, "/": index }, fetch: app.fetch });
  const stopWatching = watchPlugins();
  return { url: `http://127.0.0.1:${server.port}`, stop: () => { stopDevices(); stopWatching(); return server.stop(true); } };
}
