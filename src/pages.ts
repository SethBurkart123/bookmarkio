import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Page, PageSummary } from "./contracts";
import { body } from "./server/index";
import { json } from "./server/mcp";
import { db, emit } from "./store";

db.run("CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, doc TEXT NOT NULL)");

type Doc = { doc: string };

// shortcut: every operation reads all pages into memory; move ordering and search into SQL if notes reach ~10k pages.
const all = () => db.query<Doc, []>("SELECT doc FROM pages").all().map((r): Page => JSON.parse(r.doc));
const summary = ({ markdown, ...p }: Page): PageSummary => p;
const invalid = (message: string) => new HTTPException(400, { message });
/** How a bookmark id is written inside a reference, `[[bookmark:<id>]]`. */
const encode = (id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);

/** The pages under parentId (all of them when undefined), parents before children, siblings by position then createdAt. */
function under(pages: Page[], parentId?: string): Page[] {
  // id last, so siblings made in the same millisecond keep one order.
  const sorted = pages.toSorted((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const children = Map.groupBy(sorted, (p) => p.parentId);
  const out: Page[] = [];
  // A stack, not recursion: nesting has no depth limit.
  const todo = (children.get(parentId) ?? []).toReversed();
  for (let p = todo.pop(); p; p = todo.pop()) {
    out.push(p);
    todo.push(...(children.get(p.id) ?? []).toReversed());
  }
  return out;
}

/** The position that puts a page last among parentId's children. */
const last = (pages: Page[], parentId?: string) => Math.max(0, ...pages.filter((p) => p.parentId === parentId).map((p) => p.position)) + 1;

function save(page: Page): Page {
  db.query("INSERT OR REPLACE INTO pages (id, doc) VALUES (?, ?)").run(page.id, JSON.stringify(page));
  emit({ type: "page", page: summary(page) });
  return page;
}

export const pages = {
  list(q: { q?: string; bookmark?: string } = {}): PageSummary[] {
    let found = under(all());
    if (q.bookmark) {
      // The card forms, ![[…]] and ![[…|compact]], contain one of these too.
      const ref = `[[bookmark:${encode(q.bookmark)}`;
      found = found.filter((p) => p.markdown.includes(`${ref}]]`) || p.markdown.includes(`${ref}|`));
    }
    if (q.q) {
      const needle = q.q.toLowerCase();
      const inTitle = (p: Page) => p.title.toLowerCase().includes(needle);
      found = [...found.filter(inTitle), ...found.filter((p) => !inTitle(p) && p.markdown.toLowerCase().includes(needle))];
    }
    return found.map(summary);
  },

  get(id: string): Page {
    const row = db.query<Doc, [string]>("SELECT doc FROM pages WHERE id = ?").get(id);
    if (!row) throw new HTTPException(404, { message: `Unknown page: ${id}` });
    return JSON.parse(row.doc);
  },

  create(input: { parentId?: string; title?: string; icon?: string; markdown?: string }): Page {
    const existing = all();
    if (input.parentId && !existing.some((p) => p.id === input.parentId)) throw invalid(`Unknown parent page: ${input.parentId}`);
    const now = new Date().toISOString();
    const { parentId, title = "", icon, markdown = "" } = input;
    return save({ id: crypto.randomUUID(), parentId, title, icon, markdown, position: last(existing, parentId), createdAt: now, updatedAt: now });
  },

  update(id: string, patch: { title?: string; icon?: string | null; markdown?: string; parentId?: string | null; position?: number }): Page {
    const page = pages.get(id);
    const parentId = patch.parentId === undefined ? page.parentId : (patch.parentId ?? undefined);
    let position = patch.position ?? page.position;
    if (parentId !== page.parentId) {
      const existing = all();
      if (parentId && !existing.some((p) => p.id === parentId)) throw invalid(`Unknown parent page: ${parentId}`);
      if (parentId === id || under(existing, id).some((p) => p.id === parentId)) throw invalid("A page cannot move under itself");
      position = patch.position ?? last(existing, parentId);
    }
    const icon = patch.icon === undefined ? page.icon : (patch.icon ?? undefined);
    const { title = page.title, markdown = page.markdown } = patch;
    return save({ ...page, title, markdown, parentId, icon, position, updatedAt: new Date().toISOString() });
  },

  /** Removes the page and every page under it; returns all their ids. */
  delete(id: string): string[] {
    pages.get(id);
    const ids = [id, ...under(all(), id).map((p) => p.id)];
    db.query("DELETE FROM pages WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids)); // one statement, so all or nothing
    emit({ type: "page.deleted", ids });
    return ids;
  },
};

const Title = z.string().max(500);
const Icon = z.string().max(32); // one emoji, ZWJ sequences included
// Strict: an autosave with a misspelt key must fail, not report success for an edit that was dropped.
const Create = z.strictObject({ parentId: z.string().min(1).optional(), title: Title.optional(), icon: Icon.optional(), markdown: z.string().optional() });
const Patch = z.strictObject({
  title: Title.optional(),
  icon: Icon.nullable().optional(),
  markdown: z.string().optional(),
  parentId: z.string().min(1).nullable().optional(),
  position: z.number().min(-1e9).max(1e9).optional(),
});

export function routes(app: Hono) {
  app.get("/api/pages", (c) => c.json(pages.list({ q: c.req.query("q"), bookmark: c.req.query("bookmark") })));
  app.get("/api/pages/:id", (c) => c.json(pages.get(c.req.param("id"))));
  app.post("/api/pages", async (c) => c.json(pages.create(await body(c, Create))));
  app.patch("/api/pages/:id", async (c) => c.json(pages.update(c.req.param("id"), await body(c, Patch))));
  app.delete("/api/pages/:id", (c) => c.json({ ids: pages.delete(c.req.param("id")) }));
}

const SYNTAX =
  "Documents are markdown. Reference a bookmark inline with [[bookmark:<id>]], embed it as a card with ![[bookmark:<id>]] (or a compact one with ![[bookmark:<id>|compact]]) on its own line, link a page with [[page:<id>]] on its own line, mention a creator inline with [[creator:<plugin>:<author>]] (the plugin and author of a bookmark); in an id or author, whitespace, ], | and % are percent-encoded. Ids come from list_bookmarks and list_pages.";

export function tools(mcp: McpServer) {
  mcp.registerTool(
    "list_pages",
    {
      description: "List the user's note pages (no markdown), parents before children, siblings in order. With query: pages whose title or text contains it, title matches first.",
      inputSchema: { query: z.string().optional() },
    },
    async ({ query }) => json(pages.list({ q: query })),
  );
  mcp.registerTool("read_page", { description: `Read one note page with its markdown. ${SYNTAX}`, inputSchema: { id: z.string() } }, async ({ id }) => json(pages.get(id)));
  mcp.registerTool(
    "create_page",
    { description: `Create a note page, last among its siblings (top level without parentId). ${SYNTAX} Returns the page.`, inputSchema: Create.shape },
    async (input) => json(pages.create(input)),
  );
  mcp.registerTool(
    "update_page",
    {
      description: `Change a note page; keys left out stay. markdown replaces the whole document. icon null clears it, parentId null moves it to the top level. ${SYNTAX} Returns the page.`,
      inputSchema: { id: z.string(), ...Patch.shape },
    },
    async ({ id, ...patch }) => json(pages.update(id, patch)),
  );
  mcp.registerTool(
    "delete_page",
    { description: "Delete a note page and every page under it. Returns the deleted ids.", inputSchema: { id: z.string() } },
    async ({ id }) => json({ ids: pages.delete(id) }),
  );
}
