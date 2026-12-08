import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Bookmark, Grant, Page, PageGraph, PageSummary } from "./contracts";
import { body } from "./server/index";
import { json } from "./server/mcp";
import { db, emit, store } from "./store";

db.run("CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, doc TEXT NOT NULL)");

type Doc = { doc: string };

// shortcut: every operation reads all pages into memory; move ordering and search into SQL if notes reach ~10k pages.
function all(): Page[] {
  const list = db.query<Doc, []>("SELECT doc FROM pages").all().map((r): Page => JSON.parse(r.doc));
  const byId = new Map(list.map(p => [p.id,p]));
  const done = new Set<string>();
  // Concurrent moves can form a cycle or leave a child whose parent was deleted.
  // Expose one private root in the app until its ancestry can be established again.
  for (const start of list) {
    const chain = new Set<string>();
    let page = start;
    while (page.parentId && !done.has(page.id)) {
      if (chain.has(page.id)) {
        const cycle = [...chain];
        const root = byId.get(cycle.slice(cycle.indexOf(page.id)).sort()[0]!)!;
        root.parentId = undefined;
        root.private = true;
        break;
      }
      chain.add(page.id);
      const parent = byId.get(page.parentId);
      if (!parent) {
        page.parentId = undefined;
        page.private = true;
        break;
      }
      page = parent;
    }
    for (const id of chain) done.add(id);
  }
  return list;
}
const invalid = (message: string) => new HTTPException(400, { message });
const unknown = (id: string) => new HTTPException(404, { message: `Unknown page: ${id}` });
const unknownParent = (id: string) => invalid(`Unknown parent page: ${id}`);
const outside = () => new HTTPException(403, { message: "Outside the pages this connection may use" });

/** Who asks: a connection's grant, or undefined for the app. The app and admin see every page. */
type Who = Grant | undefined;
type Op = keyof Grant["notes"];
const limited = (who: Who): who is Grant => !!who && !who.admin;
const readsBookmarks = (who: Who) => !limited(who) || who.bookmarks.read;

/** The pages a connection may do op to: none private, by its own flag or an ancestor's; with a page list, only those and what is under them. */
function scoped(list: Page[], who: Who, op: Op): Page[] {
  if (!limited(who)) return list;
  const scope = who.notes[op];
  if (!scope) return [];
  const byId = new Map(list.map((p) => [p.id, p]));
  const chosen = scope !== true && new Set(scope);
  const may = (p: Page) => {
    let reached = !chosen;
    for (let q: Page | undefined = p; q; q = q.parentId ? byId.get(q.parentId) : undefined) {
      if (q.private) return false;
      if (chosen && chosen.has(q.id)) reached = true;
    }
    return reached;
  };
  return list.filter(may);
}

/**
 * The pages a connection reads. A page whose parent it cannot read stands at its top level, and a reference to a page it
 * cannot read becomes [[page:private-<n>]], so a hidden page's id never reaches it.
 */
function seen(list: Page[], who: Who): Page[] {
  if (!limited(who)) return list;
  const shown = new Set(scoped(list, who, "read").map((p) => p.id));
  return list
    .filter((p) => shown.has(p.id))
    .map((p) => ({ ...p, parentId: p.parentId && shown.has(p.parentId) ? p.parentId : undefined, markdown: mask(p.markdown, shown) }));
}

/**
 * Throws unless who may do op to page id, or at the top level when id is undefined. A page it cannot read or act on is
 * unknown to it, so a refusal never confirms that a hidden page exists.
 */
function check(list: Page[], who: Who, op: Op, id: string | undefined, missing = unknown) {
  if (!id) {
    if (limited(who) && who.notes[op] !== true) throw outside();
    return;
  }
  const may = (o: Op) => scoped(list, who, o).some((p) => p.id === id);
  if (!may(op)) throw may("read") ? outside() : missing(id);
}

/** The page and every page under it, all of which a connection must be allowed op to, so it never moves or deletes a private page. */
function subtree(list: Page[], who: Who, op: Op, id: string): string[] {
  const ids = [id, ...under(list, id).map((p) => p.id)];
  const allowed = new Set(scoped(list, who, op).map((p) => p.id));
  if (ids.some((p) => !allowed.has(p))) throw new HTTPException(403, { message: "This page holds private pages; only the app can move or delete it" });
  return ids;
}

/** How an id is written inside a reference, `[[bookmark:<id>]]` or `[[page:<id>]]`. */
export const encode = (id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);
/** encode's inverse; a malformed escape, typed by hand, reads as an id that matches nothing. */
const decode = (token: string) => {
  try {
    return decodeURIComponent(token);
  } catch {
    return "";
  }
};
/** References in all their forms: [[kind:id]], ![[kind:id]], ![[kind:id|compact]], and creator mentions [[creator:plugin:author]]. */
const REF = /(!?)\[\[(page|bookmark|creator):([^\]|]+)(?:\|compact)?\]\]/g;
/** The distinct references in a document, each as "kind:encoded id". */
const refs = (markdown: string) => new Set(Array.from(markdown.matchAll(REF), (m) => `${m[2]}:${m[3]}`));
/** The distinct page references in a document, each as its encoded id, in order of first appearance. */
const pageRefs = (markdown: string) => [...new Set(Array.from(markdown.matchAll(REF), (m) => (m[2] === "page" ? m[3]! : "")))].filter(Boolean);
/** Each reference to a page outside shown becomes private-<n>, n its place among the document's page references, which visibility never changes. */
function mask(markdown: string, shown: Set<string>): string {
  const all = pageRefs(markdown);
  return markdown.replace(REF, (m, _, kind: string, token: string) => (kind === "page" && !shown.has(decode(token)) ? m.replace(`:${token}`, `:private-${all.indexOf(token) + 1}`) : m));
}
/** mask's inverse for an edit of the revision that was masked: private-<n> is again that revision's nth page reference; an n it does not have stays as written. */
const unmask = (markdown: string, stored: string) => {
  const all = pageRefs(stored);
  return markdown.replace(/(\[\[page:)private-(\d+)(?=[\]|])/g, (m, start: string, n: string) => (all[+n - 1] ? start + all[+n - 1] : m));
};
/** What stands for a bookmark in a sentence or a graph: its title, else its first words. */
const label = (b: Bookmark) => b.title || b.text.split(/\s+/).slice(0, 8).join(" ");

/** Summaries of these pages; one lookup names every page and bookmark their excerpts reference. */
function summaries(list: Page[], who?: Who): PageSummary[] {
  // shortcut: an excerpt reads only the first 2000 characters, so a start of mostly embeds can come out short; widen if one does.
  const heads = list.map(({ markdown, ...page }) => ({ page, head: markdown.slice(0, 2000) }));
  const ids = { page: new Set<string>(), bookmark: new Set<string>() };
  for (const { head } of heads) for (const [, , kind, token = ""] of head.matchAll(REF)) if (kind !== "creator") ids[kind as "page" | "bookmark"].add(decode(token));
  const names = new Map<string, string>();
  const titles = db.query<{ id: string; title: string }, [string]>("SELECT id, json_extract(doc, '$.title') AS title FROM pages WHERE id IN (SELECT value FROM json_each(?))");
  const visible = limited(who) && new Set(scoped(all(), who, "read").map((p) => p.id));
  const named = [...ids.page].filter((id) => !visible || visible.has(id));
  for (const p of titles.all(JSON.stringify(named))) names.set(`page:${encode(p.id)}`, p.title || "Untitled");
  if (readsBookmarks(who)) for (const b of store.bookmarks({ ids: [...ids.bookmark] })) names.set(`bookmark:${encode(b.id)}`, label(b));
  return heads.map(({ page, head }) => ({ ...page, excerpt: excerpt(head, names) }));
}

/** The start of a document's plain text as the editor shows it: inline references read as their names, block ones and code fence lines dropped, markdown markers stripped, whitespace collapsed. */
function excerpt(markdown: string, names: Map<string, string>): string {
  const text = markdown
    .replace(/^[ \t]*\[\[page:[^\]]*\]\][ \t]*$/gm, "") // a page link alone on its line is a block
    .replace(REF, (_, embed: string, kind: string, token: string) =>
      embed ? "" : kind === "creator" ? decode(token.slice(token.indexOf(":") + 1)) : (names.get(`${kind}:${token}`) ?? ""),
    )
    .replace(/^\s*(```|~~~).*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links keep their text
    .replace(/^\s*(#{1,6}|>|[-*+](\s+\[[ xX]\])?|\d+\.)\s+/gm, "")
    .replace(/[*~`]+|(?<!\w)_+|_+(?!\w)/g, "") // emphasis and code; snake_case keeps its _
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,;:!?)])/g, "") // a reference to nothing leaves no space before punctuation
    .trim();
  const space = text.lastIndexOf(" ", 200); // cut on a word boundary unless the word is very long
  return text.length <= 200 ? text : text.slice(0, space > 100 ? space : 200);
}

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
  emit({ type: "page", page: summaries([page])[0]! });
  return page;
}

export function notifyPage(id: string) {
  const row = db.query<Doc, [string]>("SELECT doc FROM pages WHERE id = ?").get(id);
  if (row) emit({ type: "page", page: summaries([JSON.parse(row.doc)])[0]! });
  else emit({ type: "page.deleted", ids: [id] });
}

export const pages = {
  list(q: { q?: string; bookmark?: string; page?: string } = {}, who?: Who): PageSummary[] {
    let found = under(seen(all(), who));
    for (const [kind, id] of [["bookmark", q.bookmark], ["page", q.page]]) {
      if (id) found = found.filter((p) => refs(p.markdown).has(`${kind}:${encode(id)}`));
    }
    if (q.q) {
      const needle = q.q.toLowerCase();
      const inTitle = (p: Page) => p.title.toLowerCase().includes(needle);
      found = [...found.filter(inTitle), ...found.filter((p) => !inTitle(p) && p.markdown.toLowerCase().includes(needle))];
    }
    return summaries(found, who);
  },

  /** Pages (not folders) and the distinct references between them; with bookmarks, also the bookmarks they reference. */
  graph(bookmarks = false, who?: Who): PageGraph {
    const docs = seen(all(), who).filter((p) => !p.kind);
    const byRef = new Map(docs.map((p) => [`page:${encode(p.id)}`, p.id]));
    const graph: PageGraph = { nodes: docs.map(({ id, title, icon }) => ({ kind: "page", id, title, icon })), edges: [] };
    const marks: { from: string; to: string }[] = [];
    for (const p of docs) {
      for (const ref of refs(p.markdown)) {
        const to = byRef.get(ref);
        if (to && to !== p.id) graph.edges.push({ from: p.id, to, kind: "page" });
        else if (bookmarks && readsBookmarks(who) && ref.startsWith("bookmark:")) marks.push({ from: p.id, to: decode(ref.slice("bookmark:".length)) });
      }
    }
    if (marks.length) {
      // One query for every referenced bookmark; a reference to none drops out.
      const found = store.bookmarks({ ids: [...new Set(marks.map((m) => m.to))] });
      for (const b of found) graph.nodes.push({ kind: "bookmark", id: b.id, title: label(b), plugin: b.plugin });
      const ids = new Set(found.map((b) => b.id));
      for (const m of marks) if (ids.has(m.to)) graph.edges.push({ ...m, kind: "bookmark" });
    }
    return graph;
  },

  get(id: string, who?: Who): Page {
    const row = db.query<Doc, [string]>("SELECT doc FROM pages WHERE id = ?").get(id);
    // A page the caller cannot see is as unknown as one that does not exist.
    const page = row && (limited(who) ? seen(all(), who).find((p) => p.id === id) : (JSON.parse(row.doc) as Page));
    if (!page) throw unknown(id);
    return page;
  },

  create(input: { parentId?: string; kind?: "folder"; title?: string; icon?: string; markdown?: string }, who?: Who): Page {
    const existing = all();
    check(existing, who, "create", input.parentId, unknownParent);
    if (input.kind && input.markdown) throw invalid("A folder has no document");
    const now = new Date().toISOString();
    const { parentId, kind, title = "", icon, markdown = "" } = input;
    return save({ id: crypto.randomUUID(), parentId, kind, title, icon, markdown, position: last(existing, parentId), createdAt: now, updatedAt: now, revision: 1 });
  },

  update(id: string, patch: { title?: string; icon?: string | null; markdown?: string; parentId?: string | null; position?: number; private?: boolean; revision?: number }, who?: Who): Page {
    const existing = all();
    check(existing, who, "edit", id);
    const page = existing.find((p) => p.id === id)!; // as stored: the caller's view may leave out its parent
    const revision = page.revision ?? 0;
    if (patch.revision !== undefined && patch.revision !== revision)
      throw new HTTPException(409, { message: `Page changed since revision ${patch.revision}; it is at revision ${revision}. Read it again and reapply the edit.` });
    if (limited(who) && patch.private !== undefined) throw outside();
    if (page.kind && patch.markdown !== undefined) throw invalid("A folder has no document");
    const parentId = patch.parentId === undefined ? page.parentId : (patch.parentId ?? undefined);
    let position = patch.position ?? page.position;
    if (parentId !== page.parentId) {
      check(existing, who, "edit", parentId, unknownParent);
      const moved = subtree(existing, who, "edit", id);
      if (parentId && moved.includes(parentId)) throw invalid("A page cannot move under itself");
      position = patch.position ?? last(existing, parentId);
    }
    const icon = patch.icon === undefined ? page.icon : (patch.icon ?? undefined);
    const { title = page.title } = patch;
    // A connection's edit always names the revision it read, so its private-<n> references resolve against what it saw.
    const markdown = patch.markdown === undefined ? page.markdown : limited(who) ? unmask(patch.markdown, page.markdown) : patch.markdown;
    const flag = patch.private === undefined ? page.private : patch.private || undefined;
    return save({ ...page, title, markdown, parentId, icon, position, private: flag, updatedAt: new Date().toISOString(), revision: revision + 1 });
  },

  /** Removes the page and every page under it; returns all their ids. */
  delete(id: string, who?: Who): string[] {
    const existing = all();
    check(existing, who, "delete", id);
    const ids = subtree(existing, who, "delete", id);
    db.query("DELETE FROM pages WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids)); // one statement, so all or nothing
    emit({ type: "page.deleted", ids });
    return ids;
  },
};

const Title = z.string().max(500);
const Icon = z.string().max(32); // one emoji, ZWJ sequences included
// Strict: an autosave with a misspelt key must fail, not report success for an edit that was dropped.
const Create = z.strictObject({ parentId: z.string().min(1).optional(), kind: z.literal("folder").optional(), title: Title.optional(), icon: Icon.optional(), markdown: z.string().optional() });
const Patch = z.strictObject({
  title: Title.optional(),
  icon: Icon.nullable().optional(),
  markdown: z.string().optional(),
  parentId: z.string().min(1).nullable().optional(),
  position: z.number().min(-1e9).max(1e9).optional(),
  private: z.boolean().optional(),
  revision: z.number().int().min(0).optional(),
});

export function routes(app: Hono) {
  app.get("/api/pages", (c) => c.json(pages.list({ q: c.req.query("q"), bookmark: c.req.query("bookmark"), page: c.req.query("page") })));
  app.get("/api/pages/graph", (c) => c.json(pages.graph(c.req.query("bookmarks") === "true")));
  app.get("/api/pages/:id", (c) => c.json(pages.get(c.req.param("id"))));
  app.post("/api/pages", async (c) => c.json(pages.create(await body(c, Create))));
  app.patch("/api/pages/:id", async (c) => c.json(pages.update(c.req.param("id"), await body(c, Patch))));
  app.delete("/api/pages/:id", (c) => c.json({ ids: pages.delete(c.req.param("id")) }));
}

const SYNTAX =
  "Documents are markdown. Reference a bookmark inline with [[bookmark:<id>]], embed it as a card with ![[bookmark:<id>]] (or a compact one with ![[bookmark:<id>|compact]]) on its own line, mention a page inline with [[page:<id>]] (alone on its own line it shows as a page row), mention a creator inline with [[creator:<plugin>:<author>]] (the plugin and author of a bookmark); in an id or author, whitespace, ], | and % are percent-encoded. Ids come from list_bookmarks and list_pages.";

export function tools(mcp: McpServer, who: Grant) {
  // A page comes back as the connection reads it; one it may write but not read, only with what its next edit needs.
  const shown = (page: Page) => seen(all(), who).find((p) => p.id === page.id) ?? { id: page.id, revision: page.revision };
  mcp.registerTool(
    "list_pages",
    {
      description: "List the user's note pages and folders (kind \"folder\": a title and children, no document), without markdown, parents before children, siblings in order. With query: pages whose title or text contains it, title matches first.",
      inputSchema: { query: z.string().optional() },
    },
    async ({ query }) => json(pages.list({ q: query }, who)),
  );
  mcp.registerTool("read_page", { description: `Read one note page with its markdown. ${SYNTAX}`, inputSchema: { id: z.string() } }, async ({ id }) => json(pages.get(id, who)));
  mcp.registerTool(
    "create_page",
    {
      description: `Create a note page, or a folder with kind "folder" (no markdown), last among its siblings (top level without parentId). ${SYNTAX} Returns the page.`,
      inputSchema: Create.shape,
    },
    async (input) => json(shown(pages.create(input, who))),
  );
  mcp.registerTool(
    "update_page",
    {
      description: `Change a note page; keys left out stay. markdown replaces the whole document (refused on a folder). icon null clears it, parentId null moves it to the top level. revision is the one read_page returned: when the page changed since (the user edited it), nothing is changed and the call fails; read it again and reapply the edit. ${SYNTAX} Returns the page.`,
      inputSchema: { id: z.string(), ...Patch.omit({ private: true }).shape, revision: z.number().int().min(0) },
    },
    async ({ id, ...patch }) => json(shown(pages.update(id, patch, who))),
  );
  mcp.registerTool(
    "page_graph",
    {
      description:
        "How note pages reference each other: nodes are the pages (not folders), edges each distinct [[page:<id>]] from one page to another. With bookmarks: also the bookmarks they reference, as bookmark nodes and edges.",
      inputSchema: { bookmarks: z.boolean().optional() },
    },
    async ({ bookmarks }) => json(pages.graph(bookmarks, who)),
  );
  mcp.registerTool(
    "delete_page",
    { description: "Delete a note page and every page under it. Returns the deleted ids.", inputSchema: { id: z.string() } },
    async ({ id }) => json({ ids: pages.delete(id, who) }),
  );
}
