import { pageGraph, filterPages, repairTree, REF, decode, encode, under, excerpt } from "../sync-server/page-model";
export { encode } from "../sync-server/page-model";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createHash } from "node:crypto";
import { z } from "zod";
import { rowKey, TAG_COLORS, type Bookmark, type Database, type DbSource, type Grant, type Page, type PageGraph, type PageSummary } from "./contracts";
import { BUILTIN, convertValue, filterRows, libraryQuery, newDatabase, rowValues, sortRows, valueOf, columns as dbColumns, type DbRow } from "./database";
import { body } from "./server/index";
import { json } from "./server/mcp";
import { db, emit, store } from "./store";
import { collab, onPageWritten } from "./collab/desktop";

db.run("CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, doc TEXT NOT NULL)");

type Doc = { doc: string };

// shortcut: every operation reads all pages into memory; move ordering and search into SQL if notes reach ~10k pages.
function all(): Page[] {
  const list = db.query<Doc, []>("SELECT doc FROM pages").all().map((r): Page => JSON.parse(r.doc));
  return repairTree(list);
}
const invalid = (message: string) => new HTTPException(400, { message });
const unknown = (id: string) => new HTTPException(404, { message: `Unknown page: ${id}` });
const unknownParent = (id: string) => invalid(`Unknown parent page: ${id}`);
/** The most a database may take, saved. Device Sync carries a page field of at most 4 MiB, and one too big to send would hold up
 * every change queued behind it, so the edit is refused here, where it can be undone, with room left for longer ids on the wire. */
const DATABASE_BYTES = 3 * 1024 * 1024;
const fits = (database?: Database) => {
  if (database && Buffer.byteLength(JSON.stringify(database)) > DATABASE_BYTES)
    throw invalid("This database is too big to sync (over 3 MiB). Remove some rows or long cell text and try again.");
};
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
    .map((p) => ({
      ...p,
      parentId: p.parentId && shown.has(p.parentId) ? p.parentId : undefined,
      markdown: mask(p.markdown, shown),
      ...(p.database && { database: hide(p.database, shown, who), ...(maskOf(p.database, shown, who) && { databaseMask: maskOf(p.database, shown, who) }) }),
    }));
}

/** What a connection may see of a database that names pages and bookmarks: neither a hidden page, a hidden database it reads from, nor, without bookmark access, any bookmark. */
const visibleKey = (key: string, shown: Set<string>, who: Who) => (key.startsWith("page:") ? shown.has(key.slice(5)) : readsBookmarks(who));
function hide(db: Database, shown: Set<string>, who: Who): Database {
  const marks = readsBookmarks(who);
  return {
    ...db,
    sources: db.sources.filter((s) => (s.kind === "database" ? shown.has(s.database) : marks)),
    items: marks ? db.items : [],
    ...(db.removed && { removed: marks ? db.removed : [] }),
    values: Object.fromEntries(Object.entries(db.values).filter(([k]) => visibleKey(k, shown, who))),
  };
}
/** Names what hide left out of a database for this connection, so an edit made while some of it was hidden is refused once that
 * changes (a page made public, a source database shared) rather than taken as having removed what it never saw. */
function maskOf(db: Database, shown: Set<string>, who: Who): string {
  const marks = readsBookmarks(who);
  const hidden = [
    ...Object.keys(db.values).filter((k) => !visibleKey(k, shown, who)),
    ...db.sources.filter((s) => (s.kind === "database" ? !shown.has(s.database) : !marks)).map((s) => `source:${s.id}`),
    ...(!marks && (db.items.length || db.removed?.length) ? ["bookmarks"] : []),
  ].sort();
  return hidden.length ? createHash("sha256").update(hidden.join("\n")).digest("hex").slice(0, 16) : "";
}
/** hide's inverse for a connection's edit: what it could not see stays as stored. */
function unhide(edited: Database, stored: Database | undefined, list: Page[], who: Who): Database {
  if (!limited(who) || !stored) return edited;
  const shown = new Set(scoped(list, who, "read").map((p) => p.id));
  const marks = readsBookmarks(who);
  const kept = (s: Database["sources"][number]) => (s.kind === "database" ? !shown.has(s.database) : !marks);
  // A hidden row's values follow a property whose type the edit changed, as the visible ones were converted.
  const was = new Map(stored.properties.map((p) => [p.id, p.type]));
  const now = new Map(edited.properties.map((p) => [p.id, p.type]));
  const fit = (row: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(row).flatMap(([id, v]) => {
      const to = now.get(id);
      if (!to || to === was.get(id)) return [[id, v]];
      const c = convertValue(v, to);
      return c === undefined ? [] : [[id, c]];
    }));
  return {
    ...edited,
    sources: [...stored.sources.filter(kept), ...edited.sources.filter((s) => !kept(s))],
    items: marks ? edited.items : stored.items,
    ...(stored.removed || edited.removed ? { removed: marks ? edited.removed : stored.removed } : {}),
    values: { ...Object.fromEntries(Object.entries(stored.values).filter(([k]) => !visibleKey(k, shown, who)).map(([k, row]) => [k, fit(row)])), ...Object.fromEntries(Object.entries(edited.values).filter(([k]) => visibleKey(k, shown, who))) },
  };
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
  const heads = list.map(({ markdown, database: _, databaseRevision: __, databaseMask: ___, ...page }) => ({ page, head: markdown.slice(0, 2000) }));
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
onPageWritten(notifyPage);

export const pages = {
  list(q: { q?: string; bookmark?: string; page?: string } = {}, who?: Who): PageSummary[] {
    const found = filterPages(seen(all(), who), q);
    return summaries(found, who);
  },

  /** Pages (not folders) and the distinct references between them; with bookmarks, also the bookmarks they reference. */
  graph(bookmarks = false, who?: Who): PageGraph {
    return pageGraph(seen(all(), who), bookmarks && readsBookmarks(who)
      ? ids => store.bookmarks({ ids }).map(b => ({ id: b.id, plugin: b.plugin, title: label(b) }))
      : undefined);
  },

  get(id: string, who?: Who): Page {
    const row = db.query<Doc, [string]>("SELECT doc FROM pages WHERE id = ?").get(id);
    // A page the caller cannot see is as unknown as one that does not exist.
    const page = row && (limited(who) ? seen(all(), who).find((p) => p.id === id) : (JSON.parse(row.doc) as Page));
    if (!page) throw unknown(id);
    return page;
  },

  create(input: { parentId?: string; kind?: "folder" | "database"; title?: string; icon?: string; markdown?: string; database?: Database }, who?: Who): Page {
    const existing = all();
    check(existing, who, "create", input.parentId, unknownParent);
    if (input.kind === "folder" && input.markdown) throw invalid("A folder has no document");
    if (input.database && input.kind !== "database") throw invalid("Only a database has a database");
    const now = new Date().toISOString();
    const { parentId, kind, title = "", icon, markdown = "" } = input;
    const database = kind === "database" ? (input.database ?? newDatabase()) : undefined;
    fits(database);
    return save({ id: crypto.randomUUID(), parentId, kind, title, icon, markdown, ...(database && { database, databaseRevision: 0 }), position: last(existing, parentId), createdAt: now, updatedAt: now, revision: 1 });
  },

  update(id: string, patch: { title?: string; icon?: string | null; markdown?: string; database?: Database; databaseRevision?: number; databaseMask?: string; parentId?: string | null; position?: number; private?: boolean; revision?: number }, who?: Who): Page {
    const existing = all();
    check(existing, who, "edit", id);
    const page = existing.find((p) => p.id === id)!; // as stored: the caller's view may leave out its parent
    const revision = page.revision ?? 0;
    if (patch.revision !== undefined && patch.revision !== revision)
      throw new HTTPException(409, { message: `Page changed since revision ${patch.revision}; it is at revision ${revision}. Read it again and reapply the edit.` });
    if (limited(who) && patch.private !== undefined) throw outside();
    if (page.kind === "folder" && patch.markdown !== undefined) throw invalid("A folder has no document");
    if (patch.database && page.kind !== "database") throw invalid("Only a database has a database");
    // A database is saved whole, so a save made on an older copy would undo what was saved since: it must name the copy it changed.
    const databaseRevision = page.databaseRevision ?? 0;
    if (patch.database && patch.databaseRevision !== undefined && patch.databaseRevision !== databaseRevision)
      throw new HTTPException(409, { message: `Database changed since revision ${patch.databaseRevision}; it is at revision ${databaseRevision}. Read it again and reapply the edit.` });
    if (patch.database && limited(who) && patch.databaseRevision === undefined) throw invalid("A database edit names the databaseRevision it was made on");
    if (patch.database && limited(who) && page.database) {
      const shown = new Set(scoped(existing, who, "read").map((p) => p.id));
      if ((patch.databaseMask ?? "") !== maskOf(page.database, shown, who))
        throw new HTTPException(409, { message: "What this connection can see of the database changed since it was read. Read it again and reapply the edit." });
    }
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
    const database = patch.database ? unhide(patch.database, page.database, existing, who) : page.database;
    if (patch.database) fits(database);
    // The revision guards the title and document; a database saved on its own (a cell, a filter) leaves it, so an edit in flight still lands.
    const only = Object.keys(patch).every((k) => k === "database" || k === "revision" || k === "databaseRevision" || k === "databaseMask");
    const saved = save({
      ...page, title, markdown, ...(database && { database, databaseRevision: patch.database ? databaseRevision + 1 : databaseRevision }), parentId, icon, position, private: flag,
      updatedAt: new Date().toISOString(), revision: only ? revision : revision + 1,
    });
    // The page's live document takes the new text too, changing only what differs, so anyone editing it keeps typing.
    if (markdown !== page.markdown && collab.has(id)) void collab.markdownChanged(id).catch((e) => console.warn("Merging markdown into a page's document:", e));
    return saved;
  },

  /** Removes the page and every page under it; returns all their ids. */
  delete(id: string, who?: Who): string[] {
    const existing = all();
    check(existing, who, "delete", id);
    const ids = subtree(existing, who, "delete", id);
    db.query("DELETE FROM pages WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids)); // one statement, so all or nothing
    for (const removed of ids) collab.forget(removed);
    emit({ type: "page.deleted", ids });
    return ids;
  },
};

/** The bookmarks a library source brings, newest saved first; search goes through the app's index, so the caller supplies it. */
export type FindBookmarks = (source: Extract<DbSource, { kind: "library" }>) => Promise<Bookmark[]>;
export const findBookmarks = (search: (q: string) => Promise<string[]>): FindBookmarks => async (s) => {
  const ids = s.q ? await search(s.q) : undefined;
  return store.bookmarks({ ...libraryQuery(s.filters), ids, sort: "saved", limit: s.limit ?? 500 });
};

/** A database's rows as the app builds them: its sources' bookmarks (another database's as its view filters them), the ones added by hand, its own pages. */
export async function databaseRows(id: string, who: Who, find: FindBookmarks, path: string[] = [], memo = new Map<string, Promise<DbRow[]>>()): Promise<DbRow[]> {
  // One request builds each database once for each way down to it (however many sources name it that way), and never one already on the way down (a cycle).
  const page = pages.get(id, who);
  const db = page.database;
  if (!db) throw invalid("Not a database");
  const marks = readsBookmarks(who);
  const lists = !marks
    ? []
    : await Promise.all(
        db.sources.map(async (s) => {
          if (s.kind === "library") return find(s);
          if (path.length >= 4 || path.includes(s.database) || s.database === id) return [];
          const other = (() => {
            try {
              return pages.get(s.database, who);
            } catch {
              return undefined;
            }
          })();
          if (!other?.database) return [];
          const view = other.database.views.find((v) => v.id === s.view) ?? other.database.views[0]!;
          // Kept by the way down as well, since how deep it is and what is above it decide what it can read.
          const key = [other.id, ...path, id].join(" ");
          if (!memo.has(key)) memo.set(key, databaseRows(other.id, who, find, [...path, id], memo));
          return filterRows(await memo.get(key)!, view).flatMap((r) => (r.kind === "bookmark" ? [r.bookmark] : []));
        }),
      );
  const removed = new Set(db.removed ?? []);
  const seen = new Set<string>();
  const sourced = lists.flat().filter((b) => !removed.has(b.id) && !seen.has(b.id) && seen.add(b.id));
  const added = marks ? store.bookmarks({ ids: db.items.filter((i) => !seen.has(i)) }) : [];
  const values = (key: string) => rowValues(db, key);
  const kids = pages.list({}, who).filter((p) => p.parentId === id && p.kind !== "folder");
  return [
    ...sourced.map((b): DbRow => ({ key: rowKey("bookmark", b.id), kind: "bookmark", bookmark: b, values: values(rowKey("bookmark", b.id)) })),
    ...added.map((b): DbRow => ({ key: rowKey("bookmark", b.id), kind: "bookmark", bookmark: b, values: values(rowKey("bookmark", b.id)), manual: true })),
    ...kids.map((p): DbRow => ({ key: rowKey("page", p.id), kind: "page", page: p, values: values(rowKey("page", p.id)) })),
  ];
}

const Title = z.string().max(500);
const Key = z.string().min(1).max(200);
const FilterValue = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), query: z.string().max(1000), op: z.enum(["is", "is not", "contains", "does not contain", "starts with", "ends with", "is empty", "is not empty"]).optional() }),
  z.strictObject({ kind: z.literal("options"), values: z.array(z.string().max(1000)).max(500), op: z.enum(["is", "is not"]).optional() }),
  z.strictObject({ kind: z.literal("number"), min: z.number().optional(), max: z.number().optional() }),
  z.strictObject({ kind: z.literal("date"), op: z.enum(["between", "from", "to"]).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional() }),
]);
const Color = z.enum(TAG_COLORS);
const LibraryFilter = z.strictObject({
  plugin: z.string().optional(), collection: z.string().optional(), tag: z.string().optional(), author: z.string().optional(), not: z.boolean().optional(),
  authorHas: z.string().optional(), posted: z.string().optional(), saved: z.string().optional(), media: z.enum(["image", "video", "audio", "other"]).optional(),
  status: z.enum(["inbox", "archive"]).optional(),
}).refine((f) => !f.collection || f.plugin, "A collection filter names its platform too"); // collections are named per platform
/** A bookmark named in a database. Device Sync sends it as bookmark:["<plugin>","<external id>"], a little longer than the id
 * written as JSON, and the relay takes a bookmark id of at most 8,192 characters: an id that saves here also syncs. */
const BookmarkRef = z.string().min(1).refine((id) => JSON.stringify(id).length <= 8000, "That bookmark id is too long to sync");
/** A whole database, as the app saves it after every change; keys are strict so a misspelt one fails instead of vanishing. */
const DatabaseSchema = z.strictObject({
  sources: z.array(z.discriminatedUnion("kind", [
    z.strictObject({ id: Key, kind: z.literal("library"), filters: z.array(LibraryFilter).max(100), q: z.string().max(1000).optional(), limit: z.number().int().min(1).max(5000).optional() }),
    z.strictObject({ id: Key, kind: z.literal("database"), database: Key, view: Key.optional() }),
  ])).max(50),
  items: z.array(BookmarkRef).max(20000),
  removed: z.array(BookmarkRef).max(20000).optional(),
  properties: z.array(z.strictObject({
    // A property's id is its column's, so it can't be a built-in column's (status, tags, …), which would hide its values.
    id: Key.refine((id) => !BUILTIN.some((c) => c.id === id), "That id is a built-in column's"),
    name: z.string().max(200), type: z.enum(["text", "number", "select", "multi", "date", "checkbox", "url"]),
    options: z.array(z.strictObject({ value: z.string().min(1).max(200), color: Color.optional() })).max(500).optional(),
  })).max(200),
  values: z.record(z.string(), z.record(z.string(), z.union([z.string().max(100000), z.number(), z.boolean(), z.array(z.string().max(1000)).max(500), z.null()]))),
  views: z.array(z.strictObject({
    id: Key, name: z.string().max(200), layout: z.enum(["table", "board", "gallery", "list", "chart", "timeline"]),
    filters: z.array(z.strictObject({ id: Key, value: FilterValue })).max(100).optional(),
    sort: z.array(z.strictObject({ id: Key, desc: z.boolean() })).max(20).optional(),
    group: Key.optional(),
    hiddenGroups: z.array(z.string().max(1000)).max(500).optional(),
    collapsed: z.array(z.string().max(1000)).max(500).optional(),
    hidden: z.array(Key).max(300).optional(),
    order: z.array(Key).max(300).optional(),
    widths: z.record(z.string(), z.number().min(0).max(5000)).optional(),
    lines: z.record(z.string(), z.union([z.literal(1), z.literal(2), z.literal("wrap")])).optional(),
    colors: z.array(z.strictObject({ id: Key, property: Key, value: FilterValue, color: Color })).max(50).optional(),
    preview: z.enum(["content", "none"]).optional(),
    size: z.enum(["small", "medium", "large"]).optional(),
    chart: z.strictObject({
      type: z.enum(["bar", "hbar", "line", "area", "pie", "donut"]), x: Key,
      y: z.strictObject({ property: Key, agg: z.enum(["sum", "avg", "min", "max"]) }).optional(),
    }).optional(),
    timeline: z.strictObject({ start: Key, end: Key.optional(), zoom: z.enum(["week", "month", "quarter", "year"]).optional(), table: z.boolean().optional() }).optional(),
  })).min(1).max(50),
});
const Icon = z.string().max(32); // one emoji, ZWJ sequences included
// Strict: an autosave with a misspelt key must fail, not report success for an edit that was dropped.
const Create = z.strictObject({ parentId: z.string().min(1).optional(), kind: z.enum(["folder", "database"]).optional(), title: Title.optional(), icon: Icon.optional(), markdown: z.string().optional(), database: DatabaseSchema.optional() });
const Patch = z.strictObject({
  title: Title.optional(),
  icon: Icon.nullable().optional(),
  markdown: z.string().optional(),
  database: DatabaseSchema.optional(),
  databaseRevision: z.number().int().min(0).optional(),
  databaseMask: z.string().max(64).optional(),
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

export function tools(mcp: McpServer, who: Grant, find?: FindBookmarks) {
  // A page comes back as the connection reads it; one it may write but not read, only with what its next edit needs.
  const shown = (page: Page) => seen(all(), who).find((p) => p.id === page.id) ?? { id: page.id, revision: page.revision, databaseRevision: page.databaseRevision, databaseMask: page.databaseMask };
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
      description: `Create a database with kind "database", a note page, or a folder with kind "folder" (no markdown), last among its siblings (top level without parentId). ${SYNTAX} Returns the page.`,
      inputSchema: Create.shape,
    },
    async (input) => json(shown(pages.create(input, who))),
  );
  mcp.registerTool(
    "update_page",
    {
      description: `Change a note page; keys left out stay. markdown replaces the whole document (refused on a folder). icon null clears it, parentId null moves it to the top level. revision is the one read_page returned: when the page changed since (the user edited it), nothing is changed and the call fails; read it again and reapply the edit. database (a database page's, kind "database") replaces the whole database and needs databaseRevision (and databaseMask, when read_page returned one) as read_page returned them, refused the same way when the user changed the database, or what this connection may see of it, since. ${SYNTAX} Returns the page.`,
      inputSchema: { id: z.string(), ...Patch.omit({ private: true }).shape, revision: z.number().int().min(0) },
    },
    async ({ id, ...patch }) => json(shown(pages.update(id, patch, who))),
  );
  mcp.registerTool(
    "upsert_database_rows",
    {
      description: "Add existing bookmarks to a database or change their cells in batches. Use property IDs and databaseRevision from read_page (0 if absent). Omitted cells stay unchanged. Re-read on revision conflict.",
      inputSchema: {
        id: z.string(), databaseRevision: z.number().int().nonnegative().default(0),
        rows: z.array(z.strictObject({ bookmarkId: z.string(), values: DatabaseSchema.shape.values.valueType.optional() })).min(1).max(200),
      },
    },
    async ({ id, databaseRevision, rows }) => {
      const { database, databaseMask } = pages.get(id, who);
      if (!database) throw invalid("Not a database");
      const added = new Set(rows.map((r) => r.bookmarkId));
      for (const { bookmarkId, values } of rows) {
        if (!store.has(bookmarkId)) throw invalid(`Unknown bookmark: ${bookmarkId}`);
        if (!values) continue;
        for (const key of Object.keys(values)) {
          if (!database.properties.some((p) => p.id === key)) throw invalid(`Unknown property: ${key}`);
        }
        const key = rowKey("bookmark", bookmarkId);
        database.values[key] = { ...database.values[key], ...values };
      }
      database.items = [...new Set([...database.items, ...added])];
      if (database.removed) database.removed = database.removed.filter((key) => !added.has(key));
      const saved = pages.update(id, { database: DatabaseSchema.parse(database), databaseRevision, databaseMask }, who);
      return json({ id, databaseRevision: saved.databaseRevision });
    },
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
  if (find)
    mcp.registerTool(
      "query_database",
      {
        description:
          'Read a database\'s rows (list_pages marks a database with kind "database"; read_page returns its properties, sources and views). Rows are bookmarks (from its sources or added by hand) and its own pages, each with every property\'s value by property name. With view (an id from read_page\'s database.views): only the rows that view\'s filters keep, in its sort. A row\'s own page is read and edited with read_page and update_page; the database\'s own property values are in database.values, changed with update_page({ id, database }).',
        inputSchema: { id: z.string(), view: z.string().optional(), limit: z.number().int().min(1).max(1000).optional(), offset: z.number().int().min(0).optional() },
      },
      async ({ id, view, limit = 200, offset = 0 }) => {
        const db = pages.get(id, who).database;
        if (!db) throw invalid("Not a database");
        const v = view ? db.views.find((x) => x.id === view) : undefined;
        if (view && !v) throw invalid(`Unknown view: ${view}`);
        const all = await databaseRows(id, who, find);
        const rows = v ? sortRows(filterRows(all, v), v.sort) : all;
        const cols = dbColumns(db);
        // By property name; a name another property already holds gets the property's id after it (again, until it's free).
        const used = new Set<string>();
        const names = new Map(cols.map((c) => {
          const shared = !c.builtin && cols.some((x) => x !== c && x.name === c.name);
          let name = shared || used.has(c.name) ? `${c.name} (${c.id})` : c.name;
          while (used.has(name)) name = `${name} (${c.id})`;
          used.add(name);
          return [c.id, name];
        }));
        return json({
          total: rows.length,
          rows: rows.slice(offset, offset + limit).map((r) => ({
            kind: r.kind,
            id: r.kind === "bookmark" ? r.bookmark.id : r.page.id,
            values: Object.fromEntries(cols.flatMap((c) => {
              const value = valueOf(r, c.id);
              return value === undefined || value === null || (Array.isArray(value) && !value.length) ? [] : [[names.get(c.id)!, value]];
            })),
          })),
        });
      },
    );
  mcp.registerTool(
    "delete_page",
    { description: "Delete a note page and every page under it. Returns the deleted ids.", inputSchema: { id: z.string() } },
    async ({ id }) => json({ ids: pages.delete(id, who) }),
  );
}
