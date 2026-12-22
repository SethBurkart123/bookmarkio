import type { Page, PageGraph } from "../src/contracts";

export function repairTree(list: Page[]): Page[] {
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

/** How an id is written inside a reference, `[[bookmark:<id>]]` or `[[page:<id>]]`. */
export const encode = (id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);
/** encode's inverse; a malformed escape, typed by hand, reads as an id that matches nothing. */
export const decode = (token: string) => {
  try {
    return decodeURIComponent(token);
  } catch {
    return "";
  }
};
/** References in all their forms: [[kind:id]], ![[kind:id]], ![[kind:id|compact]], ![[kind:id|<width>]], a database shown in a page
 * as ![[page:id]] or ![[page:id|<view id>]], and creator mentions [[creator:plugin:author]]. */
export const REF = /(!?)\[\[(page|bookmark|creator):([^\]|]+)(?:\|[^\]|]+)?\]\]/g;
/** The distinct references in a document, each as "kind:encoded id". */
export const refs = (markdown: string) => new Set(Array.from(markdown.matchAll(REF), (m) => `${m[2]}:${m[3]}`));
/** The start of a document's plain text as the editor shows it: inline references read as their names, block ones and code fence lines dropped, markdown markers stripped, whitespace collapsed. */
export function excerpt(markdown: string, names: Map<string, string>): string {
  const text = markdown
    .replace(/^[ \t]*\[\[page:[^\]]*\]\][ \t]*$/gm, "") // a page link alone on its line is a block
    .replace(REF, (_, embed: string, kind: string, token: string) =>
      embed ? "" : kind === "creator" ? decode(token.slice(token.indexOf(":") + 1)) : (names.get(`${kind}:${token}`) ?? ""),
    )
    .replace(/^\s*(```|~~~).*$/gm, " ")
    .replace(/^[ \t]*<\/?(table|thead|tbody|tfoot|tr|td|th)\b[^>]*>(?=[ \t]*$|.*<\/t[dh]>[ \t]*$)|<\/t[dh]>[ \t]*$|&nbsp;/gim, " ") // a table with blocks in its cells
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, (row) => (/^[\s|:-]+$/.test(row) ? " " : row.replace(/(?<!\\)\|/g, " "))) // a plain table keeps its words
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
export function under(pages: Page[], parentId?: string): Page[] {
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

export function filterPages(list: Page[], q: { q?: string; bookmark?: string; page?: string }) {
  let found = under(list);
  for (const [kind, id] of [["bookmark", q.bookmark], ["page", q.page]]) {
    if (id) found = found.filter((p) => refs(p.markdown).has(`${kind}:${encode(id)}`));
  }
  if (q.q) {
    const needle = q.q.toLowerCase();
    const inTitle = (p: Page) => p.title.toLowerCase().includes(needle);
    found = [...found.filter(inTitle), ...found.filter((p) => !inTitle(p) && p.markdown.toLowerCase().includes(needle))];
  }
  return found;
}

export function pageGraph(list: Page[], bookmarks?: (ids: string[]) => { id: string; title: string; plugin: string }[]): PageGraph {
  const docs = list.filter((p) => p.kind !== "folder");
  const byRef = new Map(docs.map((p) => [`page:${encode(p.id)}`, p.id]));
  const graph: PageGraph = { nodes: docs.map(({ id, title, icon }) => ({ kind: "page", id, title, icon })), edges: [] };
  const marks: { from: string; to: string }[] = [];
  for (const p of docs) {
    for (const ref of refs(p.markdown)) {
      const to = byRef.get(ref);
      if (to && to !== p.id) graph.edges.push({ from: p.id, to, kind: "page" });
      else if (bookmarks && ref.startsWith("bookmark:")) marks.push({ from: p.id, to: decode(ref.slice("bookmark:".length)) });
    }
  }
  if (marks.length && bookmarks) {
    const found = bookmarks([...new Set(marks.map((m) => m.to))]);
    for (const b of found) graph.nodes.push({ kind: "bookmark", id: b.id, title: b.title, plugin: b.plugin });
    const ids = new Set(found.map((b) => b.id));
    for (const m of marks) if (ids.has(m.to)) graph.edges.push({ ...m, kind: "bookmark" });
  }
  return graph;
}

/** Whether a value has a database's shape (a page of kind "database"), checked wherever one arrives from outside, before anything reads it. */
export function isDatabase(value: unknown): boolean {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const text = (v: unknown, max = 1000) => typeof v === "string" && v.length > 0 && v.length <= max;
  const str = (v: unknown) => typeof v === "string" && v.length <= 10000;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const maybe = (v: unknown, check: (x: unknown) => boolean) => v === undefined || check(v);
  const list = (v: unknown, max: number, each: (x: unknown) => boolean) => Array.isArray(v) && v.length <= max && v.every(each);
  const strings = (v: unknown) => list(v, 5000, str);
  const record = (v: unknown, each: (x: unknown) => boolean) => object(v) && Object.values(v).every(each);
  const oneOf = (...allowed: unknown[]) => (v: unknown) => allowed.includes(v);
  const filterValue = (f: unknown) =>
    object(f) &&
    (f.kind === "text" ? str(f.query) && maybe(f.op, str)
      : f.kind === "options" ? strings(f.values) && maybe(f.op, str)
      : f.kind === "number" ? maybe(f.min, num) && maybe(f.max, num)
      : f.kind === "date" && maybe(f.op, str) && maybe(f.from, str) && maybe(f.to, str));
  const libraryFilter = (f: unknown) =>
    object(f) && Object.entries(f).every(([k, v]) => (k === "not" ? typeof v === "boolean" : v === undefined || str(v)));
  const source = (s: unknown) =>
    object(s) && text(s.id) &&
    (s.kind === "library"
      ? list(s.filters, 100, libraryFilter) && maybe(s.q, str) && maybe(s.limit, num)
      : s.kind === "database" && text(s.database) && maybe(s.view, str));
  const property = (p: unknown) =>
    object(p) && text(p.id) && str(p.name) && oneOf("text", "number", "select", "multi", "date", "checkbox", "url")(p.type) &&
    maybe(p.options, (o) => list(o, 500, (x) => object(x) && str(x.value) && maybe(x.color, str)));
  const view = (v: unknown) =>
    object(v) && text(v.id) && str(v.name) && oneOf("table", "board", "gallery", "list", "chart", "timeline")(v.layout) &&
    maybe(v.filters, (f) => list(f, 200, (x) => object(x) && str(x.id) && filterValue(x.value))) &&
    maybe(v.sort, (f) => list(f, 200, (x) => object(x) && str(x.id) && typeof x.desc === "boolean")) &&
    maybe(v.group, str) &&
    maybe(v.hiddenGroups, strings) && maybe(v.collapsed, strings) && maybe(v.hidden, strings) && maybe(v.order, strings) &&
    maybe(v.widths, (w) => record(w, num)) &&
    maybe(v.lines, (l) => record(l, oneOf(1, 2, "wrap"))) &&
    maybe(v.colors, (c) => list(c, 200, (x) => object(x) && str(x.id) && str(x.property) && filterValue(x.value) && str(x.color))) &&
    maybe(v.preview, oneOf("content", "none")) && maybe(v.size, oneOf("small", "medium", "large")) &&
    maybe(v.chart, (c) => object(c) && oneOf("bar", "hbar", "line", "area", "pie", "donut")(c.type) && str(c.x) && maybe(c.y, (y) => object(y) && str(y.property) && oneOf("sum", "avg", "min", "max")(y.agg))) &&
    maybe(v.timeline, (t) => object(t) && str(t.start) && maybe(t.end, str) && maybe(t.zoom, oneOf("week", "month", "quarter", "year")) && maybe(t.table, (b) => typeof b === "boolean"));
  if (!object(value)) return false;
  const { sources, items, removed, properties, values, views, edits } = value;
  return (
    // The edits a copy holds, as Device Sync names them (see src/device-sync/replica.ts).
    maybe(edits, (e) => list(e, 200, (x) => text(x, 100))) &&
    list(sources, 50, source) &&
    // A web bookmark's id is its URL, so ids take as long as any other string here (the app refuses longer ones before saving).
    list(items, 20000, (i) => text(i, 10000)) &&
    maybe(removed, (r) => list(r, 20000, (i) => text(i, 10000))) &&
    list(properties, 200, property) &&
    record(values, (row) => record(row, (v) => v === null || ["string", "number", "boolean"].includes(typeof v) || list(v, 500, (x) => typeof x === "string"))) &&
    list(views, 50, view) &&
    (views as unknown[]).length > 0
  );
}
