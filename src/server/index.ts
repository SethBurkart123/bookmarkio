import { resolve, sep } from "node:path";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import ui from "../../ui/index.html";
import { DEFAULT_MEDIA_POLICY, html, TAG_COLORS, type Access, type Account, type Bookmark, type Media, type Plugin, type SearchIndex, type SettingField, type Settings, type Sync, type TagStyle } from "../contracts";
import { reload, resolveLink } from "../links";
import { PORT, paths } from "../paths";
import { loadPlugin, loadPlugins, saveSettings, settingsOf } from "../plugins";
import { addSource, install, refresh, removeSource, sources, uninstall } from "../sources";
import { routes } from "../pages";
import { store, subscribe } from "../store";
import { mcp } from "./mcp";

export type Deps = { access: Access; media: Media; index: SearchIndex; sync: Sync };

const Policy = z.object({ enabled: z.boolean(), images: z.boolean(), videos: z.boolean(), other: z.boolean(), maxMb: z.number().min(0) });
const AccountPatch = z.object({ media: Policy.nullable().optional(), enabled: z.boolean().optional(), feedsOff: z.array(z.string()).optional(), full: z.boolean().optional() });
const Location = z.object({ location: z.string() });
export const SettingValues = z.record(z.string(), z.union([z.boolean(), z.number(), z.string()]));
const TagPatch = z.object({ color: z.enum(TAG_COLORS).nullable().optional(), icon: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable().optional() });
const BookmarksQuery = z.object({
  q: z.string().optional(),
  plugin: z.string().optional(),
  collection: z.string().optional(),
  tag: z.array(z.string()).optional(),
  scope: z.array(z.string()).optional(),
  url: z.string().optional(),
  author: z.string().optional(),
  sort: z.enum(["saved", "created", "title", "author"]).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).default(50).transform((n) => Math.min(n, 200)),
});

// What the UI and plugins show from saved media; SVG can run script, so it is not here.
const PASSIVE = /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm))(;|$)/;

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
  try {
    const { plugin, profile } = account(id);
    await deps.access.signIn(profile, await loginUrl(plugin));
    store.updateAccount(id, { status: "idle" });
    await deps.sync.run(id);
  } catch (e) {
    if (store.account(id)) store.updateAccount(id, { lastError: message(e) });
  }
}

/**
 * The one write path for tags and notes (REST and MCP): tags trimmed, de-duplicated, empties dropped; note "" removes it.
 * Tags match without regard to case, and take the spelling the tag already has.
 * addTags and removeTags apply to the stored tags, so a stale view never drops another writer's tag.
 */
export async function edit(deps: Deps, id: string, patch: { tags?: string[]; addTags?: string[]; removeTags?: string[]; note?: string }) {
  const b = bookmark(id);
  const known = [...store.facets().tags.map((t) => t.name), ...Object.keys(store.setting<Record<string, TagStyle>>("tags", {}))];
  const spelling = new Map(known.map((t) => [t.toLowerCase(), t]));
  const spell = (t: string) => spelling.get(t.trim().toLowerCase()) ?? t.trim();
  const drop = new Set(patch.removeTags?.map((t) => spell(t)));
  const tags = [...(patch.tags ?? b.tags), ...(patch.addTags ?? [])].map(spell);
  b.tags = [...new Set(tags)].filter((t) => t && !drop.has(t));
  if (patch.note === "") delete b.note;
  else if (patch.note !== undefined) b.note = patch.note;
  store.saveBookmark(b);
  await deps.index.upsert(b); // search covers tags and notes
  return b;
}

/** A pasted link's bookmark; a bad or unreachable link is the caller's error. */
const link = (deps: Deps, url: string, preview = false, plugin?: string) => resolveLink(url, deps.access, preview, plugin).catch(badRequest);

/** Saves a pasted link (REST and MCP) like a synced item; an already saved link gains the tags (and note) and the Added collection. */
export async function add(deps: Deps, input: { url: string; plugin?: string; tags?: string[]; note?: string; collections?: string[] }) {
  const { bookmark: b } = await link(deps, input.url, false, input.plugin);
  b.collections = [...new Set([...b.collections, ...(input.collections ?? [])])];
  store.saveBookmark(b);
  void deps.media.save(b);
  return edit(deps, b.id, { addTags: input.tags, note: input.note });
}

/** Re-reads a stored post through its plugin's fetch and merges it in (REST and MCP); returns the detail view. */
export async function refreshBookmark(deps: Deps, id: string) {
  const stored = bookmark(id);
  const plugin = await loadPlugin(stored.plugin);
  const owner = store.account(stored.accountId);
  if (!plugin.fetch || !owner) throw new HTTPException(400, { message: `${plugin.name} cannot reload single posts` });
  const signedOut = new HTTPException(409, { message: `${plugin.name} is signed out` });
  if (owner.status === "needs_auth") throw signedOut;
  const b = await reload(deps, plugin, owner, stored).catch((e) => {
    throw e instanceof Error && e.name === "NeedsAuth" ? signedOut : e;
  });
  if (!b) throw new HTTPException(404, { message: "The post is no longer available" });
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

/** Creates an account for the plugin and opens its sign-in window; returns before the user has signed in. */
export async function connect(deps: Deps, plugin: string) {
  await loginUrl(plugin).catch((e) => {
    throw new HTTPException(400, { message: `Cannot connect ${plugin}: ${message(e)}` });
  });
  let id = plugin;
  for (let n = 2; store.account(id); n++) id = `${plugin}-${n}`;
  // Accounts of one plugin would overwrite each other's cookies, so each takes the first profile its plugin is not in yet.
  const taken = new Set(store.accounts().filter((a) => a.plugin === plugin).map((a) => a.profile));
  let profile = "default";
  for (let n = 2; taken.has(profile); n++) profile = `default-${n}`;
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
    let body: string;
    try {
      body = String(plugins.get(b.plugin)!.render(b, view));
    } catch {
      body = String(html`${b.title && html`<h3>${b.title}</h3>`}<p>${b.text}</p>`);
    }
    return { ...b, html: body };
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
    if (origin !== undefined && origin !== `http://${host}` && origin !== EXTENSION) return c.json({ error: "Forbidden origin" }, 403);
    await next();
  });

  app.onError((e, c) => c.json({ error: message(e) }, e instanceof HTTPException ? e.status : 500));
  app.notFound((c) => c.json({ error: "Not found" }, 404));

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
    const css = (await loadPlugins()).map((p) => p.css ?? "").join("\n");
    return c.body(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  });

  app.get("/media/*", async (c) => {
    const root = resolve(paths.media);
    const file = resolve(root, decodeURIComponent(new URL(c.req.url).pathname.slice("/media/".length)));
    if (!file.startsWith(root + sep)) return c.json({ error: "Forbidden path" }, 403);
    const blob = Bun.file(file);
    if (!(await blob.exists())) return c.json({ error: "Not found" }, 404);
    // A saved page chose this file, so it must never run as a page on our origin: passive media inline, anything else a download.
    const headers = { "Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff" };
    if (!PASSIVE.test(blob.type)) Object.assign(headers, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment" });
    return new Response(blob, { headers }); // Bun answers Range requests for file bodies itself
  });

  app.get("/api/plugins", async (c) =>
    c.json((await loadPlugins()).map((p) => ({ id: p.id, name: p.name, loginUrl: p.loginUrl, canFetch: !!p.fetch, settings: p.settings, values: p.settings && settingsOf(p) }))),
  );
  app.put("/api/plugins/:id/settings", async (c) => c.json(await saveSettingsOf(deps, c.req.param("id"), await body(c, SettingValues))));

  app.get("/api/search", async (c) => c.json(await deps.index.state()));
  app.put("/api/search", async (c) => {
    const change = await body(c, z.object({ engines: z.array(z.string()).optional(), reranker: z.string().nullable().optional() }));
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

  app.post("/api/accounts", async (c) => {
    const { plugin } = await body(c, z.object({ plugin: z.string() }));
    return c.json(await connect(deps, plugin));
  });

  app.patch("/api/accounts/:id", async (c) => {
    const before = account(c.req.param("id"));
    const { media, ...switches } = await body(c, AccountPatch);
    // A key left out stays as it is; media null removes the override (updateAccount drops undefined keys).
    const after = store.updateAccount(before.id, media === undefined ? switches : { ...switches, media: media ?? undefined });
    if (after.enabled && !before.enabled && after.status === "idle") void deps.sync.run(before.id); // paused and signed-out accounts wait for the user
    return c.json(after);
  });

  app.delete("/api/accounts/:id", async (c) => {
    const { id, profile } = account(c.req.param("id"));
    const bookmarks = store.bookmarks({ accountId: id });
    store.deleteAccount(id); // a running sync of this account stops at its next item
    await Promise.all(bookmarks.map((b) => deps.index.remove(b.id)));
    // The profile goes with its last account; until then it holds the other accounts' sessions.
    if (!store.accounts().some((a) => a.profile === profile)) await deps.access.deleteProfile(profile);
    await deps.media.delete(id);
    return c.json({});
  });

  app.post("/api/accounts/:id/signin", (c) => {
    void signIn(deps, account(c.req.param("id")).id);
    return c.json({});
  });

  app.post("/api/accounts/:id/sync", (c) => {
    void deps.sync.run(account(c.req.param("id")).id);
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

  app.get("/api/bookmarks", async (c) => {
    const repeated = { tag: c.req.queries("tag"), scope: c.req.queries("scope") };
    const { q, offset, limit, ...where } = parse(BookmarksQuery, { ...c.req.query(), ...repeated });
    const ids = q ? await deps.index.search(q, 200) : undefined;
    c.header("X-Total-Count", String(store.count({ ids, ...where })));
    return c.json(await render(store.bookmarks({ ids, ...where, offset, limit }), "card"));
  });

  app.get("/api/creators", (c) => {
    const { q, limit } = parse(z.object({ q: z.string().default(""), limit: z.coerce.number().int().min(1).max(50).default(8) }), c.req.query());
    return c.json(store.creators(q, limit));
  });

  app.get("/api/bookmarks/:id", async (c) => {
    return c.json((await render([bookmark(c.req.param("id"))], c.req.query("view") === "card" ? "card" : "detail"))[0]);
  });

  app.patch("/api/bookmarks/:id", async (c) => {
    const tags = z.array(z.string()).optional();
    const patch = await body(c, z.object({ tags, addTags: tags, removeTags: tags, note: z.string().optional() }));
    return c.json(await edit(deps, c.req.param("id"), patch));
  });

  app.post("/api/bookmarks/preview", async (c) => {
    const { url, plugin } = await body(c, z.object({ url: z.string(), plugin: z.string().optional() }));
    const { bookmark, claims } = await link(deps, url, true, plugin);
    const [rendered] = await render([bookmark], "detail");
    return c.json(claims.length > 1 ? { ...rendered, claims: claims.map(({ id, name, loginUrl }) => ({ id, name, loginUrl })) } : rendered);
  });

  app.post("/api/bookmarks/:id/refresh", async (c) => c.json(await refreshBookmark(deps, c.req.param("id"))));

  app.post("/api/bookmarks", async (c) => {
    return c.json(await add(deps, await body(c, z.object({ url: z.string(), plugin: z.string().optional(), tags: z.array(z.string()).optional(), note: z.string().optional(), collections: z.array(z.string()).optional() }))));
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

  /** Removes a tag from every post and forgets its style. */
  app.delete("/api/tags/:name", async (c) => {
    const name = c.req.param("name");
    const { [name]: _, ...styles } = store.setting<Record<string, TagStyle>>("tags", {});
    store.setSetting("tags", styles);
    for (const b of store.bookmarks({ tag: name })) await edit(deps, b.id, { removeTags: [name] });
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
    setTimeout(() => process.exit(0), 100); // lets the response flush first
    return c.json({});
  });

  routes(app);

  app.post("/mcp", (c) => mcp(deps, c.req.raw));
  // Stateless: no standalone SSE stream (GET) and no sessions to end (DELETE).
  app.on(["GET", "DELETE"], "/mcp", (c) => c.json({ error: "Method not allowed" }, 405));

  // idleTimeout 0: SSE streams and long MCP calls (capture, test_sync) stay open.
  // development false: dev mode injects an inline HMR script that the UI's CSP blocks.
  // Bun's HTML route takes no headers, so "/" fetches it from a path no other page can guess and adds the anti-framing ones.
  const shell = `/${crypto.randomUUID()}`;
  const index = async (): Promise<Response> => {
    const res = await fetch(new URL(shell, server.url));
    const page = new Response(res.body, res);
    page.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    page.headers.set("X-Frame-Options", "DENY");
    return page;
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, development: false, routes: { [shell]: ui, "/": index }, fetch: app.fetch });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}
