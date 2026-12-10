import { basename, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { activeFiles, loadFile, loadPlugin, loadPlugins, pluginFile } from "../plugins";
import { accountName, allows, type Grant } from "../contracts";
import { connections } from "../connections";
import { fetchPost, resolveLink } from "../links";
import { install, sources } from "../sources";
import { tools } from "../pages";
import { validateSelection } from "../search";
import { store } from "../store";
import { normalizeView } from "../view";
import { add, addFile, connect, edit, refreshBookmark, resume, saveSettingsOf, Selection, SettingValues, type Deps } from "./index";

const CONTRACTS = join(import.meta.dir, "../contracts.ts");

const LIBRARY = `Tagging: list_bookmarks with untagged: true (page with offset) -> tag_bookmarks in bulk, reusing the user's existing tags.

Notes: pages are the user's own notes, nested to any depth; each document is markdown. References: [[bookmark:<id>]] mentions
a bookmark inline, ![[bookmark:<id>]] on its own line embeds it as a card, [[page:<id>]] mentions a page inline, or alone on its line shows it as a row.
Ids come from list_bookmarks and list_pages. Edit a page with the revision read_page gave you; a refused edit means the user changed it meanwhile.
A page this connection may not see is referenced as [[page:private-<n>]]: keep such references as they are.
This connection sees only what the user granted it: tools it may not use are not listed.`;

const INSTRUCTIONS = `Bookmarkio pulls a user's saved posts from platforms into one local database. Each platform is a plugin:
one TypeScript file that default-exports a Plugin created with definePlugin<Meta>(...) imported from "bookmarkio" (its SDK is ${CONTRACTS};
read it: Plugin, Feed, SyncContext, PublicContext, Item, Author, View, Block, NeedsAuth, html, blocks, definePackagePlugin).
All plugins (bundled and personal) import from "bookmarkio".
- match(url) synchronously claims URLs without network calls; read(url, ctx) reads public metadata via ctx.json/ctx.fetch/ctx.page();
  probe(url, ctx) handles host-agnostic platforms (Mastodon, Discourse).
- feeds(ctx) lists the account's saved lists (Bookmarks, Likes, playlists); sync(ctx, feed) drives the signed-in Playwright page ctx.page
  and yields that feed's Items newest-saved first.
- render(bookmark, "card" | "detail") returns a semantic View ({ blocks: [...] }) — mixing { kind: "custom", html } whenever a section needs custom markup —
  or returns html\`\` directly for a fully custom UI (with optional scoped css). No scripts.
A plugin file may also "export const engine" (SearchEngine) and "export const reranker" (Reranker), beside or instead of the default export.
Each may declare settings (SettingField[]: select, boolean, number, or text); the app renders the fields, stores values, and passes them in ctx.settings.

Rules: plugins run on a real person's account.
- Read-only: never like, post, follow or change anything on the site.
- One request at a time, with human-ish pauses (1-3 s) between pages.
- Never hard-code tokens, cookies, query ids or usernames: read them from the signed-in page at run time.
- Logged out: throw new NeedsAuth(). Site shape changed: throw an Error saying exactly what was expected and what came back.
- Prefer semantic View blocks (header, title, text, article, code, chips, media, link-card, quote, poll, facts, metrics, thread, comments, actions, disclosure)
  over custom CSS so Feed, Grid, Table, Detail, and Hosted views stay consistent. Use { kind: "custom", html } + optional scoped css only when a bespoke widget is needed.
- Put author info (name, handle, avatar, verified, url) on Item.creator and site info on Item.site so Grid, Table, and Creators work automatically.

A. Repair a paused account
1. inspect_account: its error, last sync log, plugin source, AND lastFailure (an automatic snapshot captured right when the failed sync/fetch threw: exact final URL, DOM, screenshot, console errors, and recent JSON / GraphQL / multipart / error XHR responses).
2. Read the files in lastFailure first! Only call capture if lastFailure is missing or you need to load a different page/scrolls.
3. write_plugin with the fix.
4. test_sync until every feed returns correct items (and test_url with accountId if the plugin also implements fetch/render).
5. resume_account.

B. Add a new signed-in platform
0. list_sources: a Git source may already offer it (state "available"); then install_plugin it and go on at step 3.
1. read_plugin an existing plugin (list_plugins) as the example; the contract is ${CONTRACTS}.
2. write_plugin a first version under a new id: name, loginUrl, feeds (ids must stay stable: the user's on/off switches
   key on them), and a sync that throws new Error("not built yet"). list_plugins must show it loading.
3. connect_account: a sign-in window opens on the user's screen. Ask the human to log in and close the window, then poll
   list_accounts until the account's status leaves needs_auth. Its first sync then fails with "not built yet"; expected.
4. capture the saved-items pages (scrolls for more) and read the saved DOM, screenshot and responses: endpoint, pagination, fields.
5. write_plugin the real sync, Meta type, and semantic View render (card and detail).
6. test_sync with a limit above one page until every feed returns correct items across several pages (any failure returns log + lastFailure automatically).
7. resume_account for a real sync.

C. Add a public link plugin (no sign-in needed)
1. capture with just url (omit accountId) to inspect how the site lays out its DOM and API responses in a signed-out headless browser.
2. write_plugin with match(url) / probe(url, ctx), read(url, ctx), and render(b, view).
3. test_url with url and plugin to dry-run match/read/render (card + detail) without saving anything to the library.

${LIBRARY}`;

/** What each library tool needs; every other tool (plugin code, signed-in browsers, local files, settings) is admin only, new ones included. */
const NEEDS: Record<string, (g: Grant) => boolean> = {
  list_bookmarks: (g) => g.bookmarks.read,
  add_bookmark: (g) => g.bookmarks.create,
  tag_bookmarks: (g) => g.bookmarks.edit,
  refresh_bookmark: (g) => g.bookmarks.read && g.bookmarks.edit,
  list_pages: (g) => allows(g.notes.read),
  read_page: (g) => allows(g.notes.read),
  page_graph: (g) => allows(g.notes.read),
  create_page: (g) => allows(g.notes.create),
  update_page: (g) => allows(g.notes.edit),
  delete_page: (g) => allows(g.notes.delete),
};

export const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

/** Bun's syntax errors keep their line in position, and a file with several comes as an AggregateError. */
function loadError(e: any): string {
  if (e instanceof AggregateError) return e.errors.map(loadError).join("\n");
  return e?.position ? `line ${e.position.line}:${e.position.column} ${e.message}` : String(e?.message ?? e);
}

function account(id: string) {
  const a = store.account(id);
  if (!a) throw new Error(`Unknown account: ${id}. Call list_accounts for valid ids.`);
  return a;
}

function server(deps: Deps, grant: Grant) {
  const mcp = new McpServer({ name: "bookmarkio", version: "1.0.0" }, { instructions: grant.admin ? INSTRUCTIONS : LIBRARY });
  // Every tool passes here, so one the grant does not name is removed before the client can list or call it.
  const register = mcp.registerTool.bind(mcp);
  mcp.registerTool = ((name: string, ...rest: [any, any]) => {
    const tool = register(name, ...rest);
    if (!grant.admin && !NEEDS[name]?.(grant)) tool.remove();
    return tool;
  }) as typeof mcp.registerTool;

  mcp.registerTool(
    "list_bookmarks",
    {
      description:
        "List the user's bookmarks newest saved first, or search them best match first when query is set (top 200 matches); sort orders either by a field (ties by id). Filters combine. Video search hits include matching moments in seconds, best section first. Returns compact rows (text cut to 300 chars); page with offset until fewer than limit come back.",
      inputSchema: {
        query: z.string().optional(),
        plugin: z.string().optional(),
        collection: z.string().optional(),
        scope: z.array(z.string()).optional().describe('Any of these: "<plugin>" or "<plugin>/<collection>".'),
        tag: z.union([z.string(), z.array(z.string())]).optional().describe("Every one of these."),
        untagged: z.boolean().optional().describe("Only bookmarks with no tags."),
        author: z.string().optional().describe("Exactly this author (the creator)."),
        sort: z.enum(["posted", "saved", "title", "author"]).optional().describe("Default posted: when it was posted, else when it was saved; title: the title, else the text."),
        dir: z.enum(["asc", "desc"]).optional().describe("Default desc."),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ query, untagged, offset = 0, limit = 50, ...where }) => {
      const hits = query ? await deps.index.search(query, 200) : undefined;
      const ids = hits?.map(h => h.id);
      const moments = new Map(hits?.map(h => [h.id, h.moments]));
      // shortcut: untagged filters in memory after loading every match; move it into the store's SQL if libraries reach ~100k.
      const rows = untagged
        ? store.bookmarks({ ids, ...where }).filter((b) => !b.tags.length).slice(offset, offset + limit)
        : store.bookmarks({ ids, ...where, offset, limit });
      return json(
        rows.map(({ id, plugin, collections, tags, note, url, title, author, text, createdAt, savedAt }) => ({
          id, plugin, collections, tags, note, url, title, author, text: text.slice(0, 300), createdAt, savedAt, moments: moments.get(id),
        })),
      );
    },
  );

  mcp.registerTool(
    "tag_bookmarks",
    {
      description: "Add and/or remove tags on many bookmarks at once (ids from list_bookmarks). Tags are trimmed and de-duplicated. Returns each bookmark's id and resulting tags.",
      inputSchema: { ids: z.array(z.string()).min(1), add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() },
    },
    async ({ ids, add = [], remove = [] }) => {
      const missing = ids.filter((id) => !store.has(id));
      if (missing.length) throw new Error(`Unknown bookmarks: ${missing.join(", ")}. Nothing was changed.`);
      const results = [];
      for (const id of ids) {
        const { tags: saved } = await edit(deps, id, { addTags: add, removeTags: remove });
        results.push(grant.admin || grant.bookmarks.read ? { id, tags: saved } : { id });
      }
      return json(results);
    },
  );

  mcp.registerTool(
    "add_bookmark",
    {
      description:
        "Save a link (http/https) as a bookmark: its page is fetched for title, description and preview image. A link already saved comes back with the tags added (and the note replaced, if given). plugin picks which of the plugins that claim the link reads it (the first by default). Returns the bookmark.",
      inputSchema: { url: z.string(), plugin: z.string().optional(), tags: z.array(z.string()).optional(), note: z.string().optional() },
    },
    async (input) => {
      const b = await add(deps, input, grant.admin || grant.bookmarks.edit);
      return json(grant.admin || grant.bookmarks.read ? b : { id: b.id, url: b.url });
    },
  );

  mcp.registerTool(
    "add_file",
    {
      description: "Save a file as a bookmark (a PDF, an image, any file), read from this path on the machine the Bookmarkio server runs on, not the caller's. The same bytes return the stored bookmark. Returns the bookmark.",
      inputSchema: { path: z.string() },
    },
    async ({ path }) => json(await addFile(deps, Bun.file(path), basename(path))),
  );

  mcp.registerTool(
    "refresh_bookmark",
    {
      description: "Re-read one bookmark's post in full (a thread, latest numbers) through its account's signed-in browser, keeping its tags, note and collections. replies: also read other people's top replies (slower). Takes several seconds. Returns the bookmark.",
      inputSchema: { id: z.string(), replies: z.boolean().optional() },
    },
    async ({ id, replies }) => {
      const { html, ...b } = await refreshBookmark(deps, id, { replies });
      return json(b);
    },
  );

  mcp.registerTool(
    "list_accounts",
    { description: "List accounts (one per signed-in platform profile) with status (idle | syncing | paused | needs_auth), lastError, the signed-in identity, the display name, its sign-in (profile, shared by accounts of different plugins) and count of saved bookmarks. A paused account has a broken plugin to repair." },
    async () => {
      const platforms = new Map((await loadPlugins()).map((p) => [p.id, p.name]));
      return json(store.listAccounts().map((a) => ({ ...a, name: accountName(a, platforms.get(a.plugin) ?? a.plugin) })));
    },
  );

  mcp.registerTool(
    "inspect_account",
    {
      description: `Start of a repair: the account, its lastError, the log of its last sync run, its plugin's file path and current source, and lastFailure (if the last failed sync/fetch captured the browser's DOM, screenshot, console errors and recent JSON/error XHR responses right when it threw — inspect these files before calling capture). Plugins default-export the Plugin interface from ${CONTRACTS}.`,
      inputSchema: { accountId: z.string() },
    },
    async ({ accountId }) => {
      const a = account(accountId);
      const file = pluginFile(a.plugin);
      const lastFailure = await deps.access.lastFailure?.(accountId);
      return json({
        account: a,
        lastError: a.lastError,
        log: deps.sync.log(accountId),
        pluginFile: file,
        pluginSource: await Bun.file(file).text(),
        ...(lastFailure && { lastFailure }),
      });
    },
  );

  mcp.registerTool(
    "capture",
    {
      description:
        "Open a URL headlessly and save what it loads: final URL, title, DOM, screenshot, console errors, and fetch/xhr responses (JSON, GraphQL, multipart/streaming, or HTTP >= 400). Pass accountId to use that account's signed-in browser profile, or omit accountId for a disposable signed-out browser. Returns file paths on disk; scrolls loads more of an infinite feed.",
      inputSchema: { accountId: z.string().optional(), url: z.string().url(), waitMs: z.number().int().min(0).optional(), scrolls: z.number().int().min(0).optional() },
    },
    async ({ accountId, url, waitMs, scrolls }) =>
      json(await deps.access.capture(accountId ? account(accountId).profile : undefined, url, { waitMs, scrolls })),
  );

  mcp.registerTool(
    "list_plugins",
    {
      description:
        "List every plugin file with its id, name, loginUrl, file path and whether it loads. A file that fails to load (syntax error, no plugin exports) is listed with its error.",
    },
    async () => {
      const plugins = [...activeFiles()].map(async ([id, file]) => {
        try {
          const mod = await loadFile(file);
          const name = (mod.default ?? mod.engine ?? mod.reranker)!.name;
          const loginUrl = mod.default?.loginUrl;
          return { id, name, loginUrl, file, loads: true };
        } catch (e) {
          return { id, file, loads: false, error: loadError(e) };
        }
      });
      return json(await Promise.all(plugins));
    },
  );

  mcp.registerTool(
    "list_sources",
    {
      description:
        "List where plugins come from: local folders and files in load order (state active, or shadowed by an earlier one with the same id), then Git sources with the plugins they offer (state available, installed or update).",
    },
    async () => json(await sources()),
  );

  mcp.registerTool(
    "install_plugin",
    {
      description: "Install (or update) a plugin from a Git source listed by list_sources: copies it into the user's plugin folder. Returns whether the file changed.",
      inputSchema: { location: z.string().describe("The Git source's location, as list_sources gives it."), id: z.string() },
    },
    async ({ location, id }) => json(install(location, id)),
  );

  mcp.registerTool(
    "connect_account",
    {
      description:
        "Create an account for a plugin and open its sign-in window on the user's screen. Returns the account at once, status needs_auth. Ask the human to log in in that window and then close it; poll list_accounts until this account's status leaves needs_auth before continuing. Pass profile (from list_accounts) to reuse an existing sign-in, so a shared login (Google) needs one click; without it the sign-in is new.",
      inputSchema: { plugin: z.string(), profile: z.string().optional() },
    },
    async ({ plugin, profile }) => json(await connect(deps, plugin, profile)),
  );

  mcp.registerTool(
    "read_plugin",
    { description: "Read a plugin's TypeScript source by plugin id (e.g. \"x\", \"reddit\").", inputSchema: { id: z.string() } },
    async ({ id }) => json({ file: pluginFile(id), source: await Bun.file(pluginFile(id)).text() }),
  );

  mcp.registerTool(
    "write_plugin",
    {
      description: `Create or replace a plugin's TypeScript source (the whole file); a new id creates a new plugin in the user's plugin folder. It must import from "bookmarkio" and export a default Plugin, named engine, or named reranker (${CONTRACTS}). Takes effect on the next sync with no restart; run test_sync to check it before resume_account.`,
      inputSchema: { id: z.string(), source: z.string() },
    },
    async ({ id, source }) => {
      const file = pluginFile(id);
      await Bun.write(file, source);
      return json({ file, bytes: source.length });
    },
  );

  mcp.registerTool(
    "test_sync",
    {
      description:
        "Dry-run the account's plugin, freshly loaded from disk, on its signed-in profile. Stores nothing. Returns each feed with the items it yielded (limit is per feed), the log lines, and if it threw: the error plus lastFailure (DOM, screenshot, console errors, and captured responses).",
      inputSchema: { accountId: z.string(), limit: z.number().int().min(1).optional() },
    },
    async ({ accountId, limit }) => {
      const a = account(accountId);
      const res = await deps.sync.test(a.id, limit);
      const lastFailure = res.error ? await deps.access.lastFailure?.(a.id) : undefined;
      return json({ ...res, ...(lastFailure && { lastFailure }) });
    },
  );

  mcp.registerTool(
    "test_url",
    {
      description:
        "Dry-run a plugin's URL handling (match/probe/read, or signed-in fetch when accountId is given) and its card + detail renderers on a URL. Stores nothing. Useful when building or debugging public link plugins or single-post fetch/render.",
      inputSchema: {
        url: z.string().url(),
        plugin: z.string().optional().describe("Plugin id to test; omit to auto-select via match/probe."),
        accountId: z.string().optional().describe("Account id to test signed-in fetch() instead of public read()."),
        replies: z.boolean().optional().describe("Pass { replies: true } to signed-in fetch()."),
      },
    },
    async ({ url, plugin: pluginId, accountId, replies }) => {
      try {
        if (accountId) {
          const a = account(accountId);
          const p = await loadPlugin(pluginId ?? a.plugin);
          if (!p.fetch) throw new Error(`Plugin ${p.id} does not implement fetch()`);
          const item = await fetchPost(deps.access, p, a, new URL(url), { replies });
          if (!item) return json({ plugin: p.id, item: null });
          const b = {
            ...item,
            id: `${a.id}:${item.externalId}`,
            accountId: a.id,
            plugin: p.id,
            savedAt: new Date().toISOString(),
            attachments: item.attachments ?? [],
            meta: item.meta ?? {},
            collections: [],
            tags: [],
          };
          const card = p.render?.(b, "card");
          const detail = p.render?.(b, "detail");
          return json({
            plugin: p.id,
            item,
            cardView: card !== undefined ? normalizeView(card) : undefined,
            detailView: detail !== undefined ? normalizeView(detail) : undefined,
          });
        }
        const { bookmark: b, claims } = await resolveLink(url, deps.access, true, pluginId, true);
        const p = await loadPlugin(b.plugin).catch(() => undefined);
        const card = p?.render?.(b, "card");
        const detail = p?.render?.(b, "detail");
        return json({
          plugin: b.plugin,
          claims,
          bookmark: b,
          cardView: card !== undefined ? normalizeView(card) : undefined,
          detailView: detail !== undefined ? normalizeView(detail) : undefined,
        });
      } catch (e) {
        const lastFailure = accountId ? await deps.access.lastFailure?.(accountId) : undefined;
        return json({
          error: e instanceof Error ? e.message : String(e),
          ...(lastFailure && { lastFailure }),
        });
      }
    },
  );

  mcp.registerTool(
    "resume_account",
    { description: "Clear the account's error, unpause it and start a real sync. Call after test_sync returns correct items.", inputSchema: { accountId: z.string() } },
    async ({ accountId }) => {
      resume(deps, account(accountId).id);
      return json(store.account(accountId));
    },
  );

  mcp.registerTool(
    "cancel_sync",
    { description: "Stop the account's running or queued sync; what it stored so far stays.", inputSchema: { accountId: z.string() } },
    async ({ accountId }) => {
      deps.sync.cancel(account(accountId).id);
      return json(store.account(accountId));
    },
  );

  mcp.registerTool(
    "list_search_engines",
    {
      description:
        "List the search engines and rerankers, built in and from plugins, with their settings (declaration and values). Engines come enabled first in the order they are asked, with progress while an index is being built and the last error; reranker is the enabled one's id.",
    },
    async () => json(await deps.index.state()),
  );

  mcp.registerTool(
    "set_search",
    {
      description:
        "Change search (ids from list_search_engines). engines: the enabled engine ids in the order they are asked; a newly enabled one indexes the library in the background. weights: per-engine numbers from 0 to 10, default 1. reranker: the one to enable, null for none. settings: values for one plugin's settings (a platform, engine or reranker); keys left out stay. Returns the new state.",
      inputSchema: { ...Selection, settings: z.object({ id: z.string(), values: SettingValues }).optional() },
    },
    async ({ settings, ...change }) => {
      if (settings) {
        const { engines, rerankers } = await deps.index.state();
        validateSelection(change, engines, rerankers);
        await saveSettingsOf(deps, settings.id, settings.values);
      }
      return json(await deps.index.set(change));
    },
  );

  mcp.registerTool(
    "reindex_search",
    {
      description: "Feed the whole library again to one enabled search engine, or to every enabled one, in the background. Returns the state at once; poll list_search_engines for progress.",
      inputSchema: { engine: z.string().optional() },
    },
    async ({ engine }) => {
      void deps.index.reindex(engine);
      return json(await deps.index.state());
    },
  );

  tools(mcp, grant);

  return mcp;
}

/** Stateless Streamable HTTP: a fresh server and transport per request, built for the grant of the key the request carries. */
export async function mcp(deps: Deps, request: Request) {
  const grant = connections.authorize(request.headers.get("authorization"));
  if (!grant)
    return Response.json(
      { error: "Missing or unknown key. Create a connection in Bookmarkio Settings > AI connections and send its key as Authorization: Bearer <key>." },
      { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="Bookmarkio"' } },
    );
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server(deps, grant).connect(transport);
  return transport.handleRequest(request);
}
