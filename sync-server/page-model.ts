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
/** References in all their forms: [[kind:id]], ![[kind:id]], ![[kind:id|compact]], ![[kind:id|<width>]], and creator mentions [[creator:plugin:author]]. */
export const REF = /(!?)\[\[(page|bookmark|creator):([^\]|]+)(?:\|(?:compact|\d+))?\]\]/g;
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
  const docs = list.filter((p) => !p.kind);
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
