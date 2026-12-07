import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { pluginFile } from "../plugins";
import { store } from "../store";
import { resume, type Deps } from "./index";

const CONTRACTS = join(import.meta.dir, "../contracts.ts");

const INSTRUCTIONS = `bookmarkest pulls a user's saved posts from platforms (X, Reddit, YouTube, ...) into one local database.
Each platform is a plugin: a TypeScript file that default-exports the \`Plugin\` interface from ${CONTRACTS}
(read that file first: Plugin, SyncContext, Item, NeedsAuth, html). A plugin's sync(ctx) drives a signed-in
Playwright page (ctx.page) and yields Items newest-saved first; render(bookmark) returns the feed card built with html\`\`.
When a platform changes, the account's sync fails and the account is paused. Repair loop:
inspect_account (error, last sync log, plugin source) -> capture (see what the page loads now) ->
write_plugin (fixed source) -> test_sync (dry run, repeat until it yields correct items) -> resume_account.`;

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

function account(id: string) {
  const a = store.account(id);
  if (!a) throw new Error(`Unknown account: ${id}. Call list_accounts for valid ids.`);
  return a;
}

function server(deps: Deps) {
  const mcp = new McpServer({ name: "bookmarkest", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  mcp.registerTool(
    "search_bookmarks",
    {
      description: "Search the user's saved bookmarks across every platform, best match first.",
      inputSchema: { query: z.string(), limit: z.number().int().min(1).max(200).optional() },
    },
    async ({ query, limit }) => {
      const ids = await deps.index.search(query, limit ?? 20);
      return json(store.bookmarks({ ids }).map(({ id, url, title, author, text, plugin, savedAt }) => ({ id, url, title, author, text, plugin, savedAt })));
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
    async ({ accountId, url, waitMs, scrolls }) => json(await deps.access.capture(account(accountId).id, url, { waitMs, scrolls })),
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
      description: "Dry-run the account's plugin, freshly loaded from disk, on its signed-in profile. Stores nothing. Returns the items it yielded, its log lines and the error if it threw.",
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
