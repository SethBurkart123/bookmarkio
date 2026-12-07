import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { pluginFile } from "../plugins";
import { store } from "../store";
import { edit, resume, type Deps } from "./index";

const CONTRACTS = join(import.meta.dir, "../contracts.ts");

const INSTRUCTIONS = `bookmarkest pulls a user's saved posts from platforms (X, Reddit, YouTube, ...) into one local database.
Each platform is a plugin: a TypeScript file that default-exports the \`Plugin\` interface from ${CONTRACTS}
(read that file first: Plugin, Feed, SyncContext, Item, NeedsAuth, html). feeds(ctx) lists the account's saved lists
(Bookmarks, Likes, playlists); sync(ctx, feed) drives a signed-in Playwright page (ctx.page) and yields one feed's Items
newest-saved first. render(bookmark, view) returns the timeline "card" or the opened "detail" view, built with html\`\`:
plain HTML only, no scripts (<details>, <video controls> and links for interaction).
When a platform changes, the account's sync fails and the account is paused. Repair loop:
inspect_account (error, last sync log, plugin source) -> capture (see what the page loads now) ->
write_plugin (fixed source) -> test_sync (dry run per feed, repeat until it yields correct items) -> resume_account.
Every bookmark carries collections (the feeds it was found in) and tags. Tagging loop:
list_bookmarks with untagged: true (page with offset) -> decide tags from each row -> tag_bookmarks in bulk.
Reuse the user's existing tags where they fit.`;

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

function account(id: string) {
  const a = store.account(id);
  if (!a) throw new Error(`Unknown account: ${id}. Call list_accounts for valid ids.`);
  return a;
}

function server(deps: Deps) {
  const mcp = new McpServer({ name: "bookmarkest", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  mcp.registerTool(
    "list_bookmarks",
    {
      description:
        "List the user's bookmarks newest first, or search them best match first when query is set (top 200 matches). Filters combine. Returns compact rows (text cut to 300 chars); page with offset until fewer than limit come back.",
      inputSchema: {
        query: z.string().optional(),
        plugin: z.string().optional(),
        collection: z.string().optional(),
        tag: z.string().optional(),
        untagged: z.boolean().optional().describe("Only bookmarks with no tags."),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ query, untagged, offset = 0, limit = 50, ...where }) => {
      const ids = query ? await deps.index.search(query, 200) : undefined;
      // shortcut: untagged filters in memory after loading every match; move it into the store's SQL if libraries reach ~100k.
      const rows = untagged
        ? store.bookmarks({ ids, ...where }).filter((b) => !b.tags.length).slice(offset, offset + limit)
        : store.bookmarks({ ids, ...where, offset, limit });
      return json(
        rows.map(({ id, plugin, collections, tags, note, url, title, author, text, savedAt }) => ({
          id, plugin, collections, tags, note, url, title, author, text: text.slice(0, 300), savedAt,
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
      const drop = new Set(remove.map((t) => t.trim()));
      const results = [];
      for (const id of ids) {
        const tags = [...store.bookmark(id)!.tags, ...add].filter((t) => !drop.has(t.trim()));
        const { tags: saved } = await edit(deps, id, { tags });
        results.push({ id, tags: saved });
      }
      return json(results);
    },
  );

  mcp.registerTool(
    "list_accounts",
    { description: "List accounts (one per signed-in platform profile) with status (idle | syncing | paused | needs_auth) and lastError. A paused account has a broken plugin to repair." },
    async () => json(store.accounts()),
  );

  mcp.registerTool(
    "inspect_account",
    {
      description: `Start of a repair: the account, its lastError, the log of its last sync run, and its plugin's file path and current source. Plugins default-export the Plugin interface from ${CONTRACTS}.`,
      inputSchema: { accountId: z.string() },
    },
    async ({ accountId }) => {
      const a = account(accountId);
      const file = pluginFile(a.plugin);
      return json({ account: a, lastError: a.lastError, log: deps.sync.log(accountId), pluginFile: file, pluginSource: await Bun.file(file).text() });
    },
  );

  mcp.registerTool(
    "capture",
    {
      description:
        "Open a URL headlessly in the account's signed-in browser profile and save what it loads: every JSON fetch/xhr response (url, method, request headers, post data, body file), the DOM and a screenshot. Returns an index of files on disk; read them to find the data the plugin should pull. scrolls loads more of an infinite feed.",
      inputSchema: { accountId: z.string(), url: z.string().url(), waitMs: z.number().int().min(0).optional(), scrolls: z.number().int().min(0).optional() },
    },
    async ({ accountId, url, waitMs, scrolls }) => json(await deps.access.capture(account(accountId).profile, url, { waitMs, scrolls })),
  );

  mcp.registerTool(
    "read_plugin",
    { description: "Read a plugin's TypeScript source by plugin id (e.g. \"x\", \"reddit\").", inputSchema: { id: z.string() } },
    async ({ id }) => json({ file: pluginFile(id), source: await Bun.file(pluginFile(id)).text() }),
  );

  mcp.registerTool(
    "write_plugin",
    {
      description: `Replace a plugin's TypeScript source (the whole file). It must default-export a Plugin (${CONTRACTS}). Takes effect on the next sync with no restart; run test_sync to check it before resume_account.`,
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
        "Dry-run the account's plugin, freshly loaded from disk, on its signed-in profile. Stores nothing. Returns each feed with the items it yielded (limit is per feed), the log lines and the error if it threw.",
      inputSchema: { accountId: z.string(), limit: z.number().int().min(1).optional() },
    },
    async ({ accountId, limit }) => json(await deps.sync.test(account(accountId).id, limit)),
  );

  mcp.registerTool(
    "resume_account",
    { description: "Clear the account's error, unpause it and start a real sync. Call after test_sync returns correct items.", inputSchema: { accountId: z.string() } },
    async ({ accountId }) => {
      resume(deps, account(accountId).id);
      return json(store.account(accountId));
    },
  );

  return mcp;
}

/** Stateless Streamable HTTP: a fresh server and transport per request. */
export async function mcp(deps: Deps, request: Request) {
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server(deps).connect(transport);
  return transport.handleRequest(request);
}
