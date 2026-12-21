import type { Database } from "bun:sqlite";
import type { createLibrary } from "./library";
import { decode, encode, filterPages, pageGraph, repairTree, under } from "./page-model";
import { WriteError, type createWriter } from "./writes";

export function hostedPages(db: Database, library: ReturnType<typeof createLibrary>, mutate: ReturnType<typeof createWriter>,
  tombstone: (owner: number, id: string) => void, body: (req: Request) => Promise<Record<string, unknown>>) {
  const live = db.query<{ id: string }, [number]>(
    "SELECT id FROM changes WHERE owner=? AND entity='page' AND field='$alive' AND value='true'"
  );
  function get(owner: number, id: string) {
    const doc = library.document(owner, "page", id)?.detail;
    if (!doc || !("markdown" in doc)) throw new WriteError(404, "Page unavailable");
    return doc;
  }
  const all = (owner: number) => repairTree(live.all(owner).map(({ id }) => get(owner, id)));
  const remove = db.transaction((owner: number, id: string) => {
    const list = all(owner);
    if (!list.some(p => p.id === id)) throw new WriteError(404, "Page unavailable");
    const ids = [id, ...under(list, id).map(p => p.id)];
    for (const removed of ids) tombstone(owner, removed);
    return { ids };
  }).immediate;
  return async (owner: number, req: Request, url: URL) => {
    const match = /^\/api\/pages(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return;
    const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "private, no-store" } });
    const id = match[1] && decode(match[1]);
    if (match[1] && !id) throw new WriteError(400, "Invalid page ID");
    if ((req.method === "POST" && !id) || (req.method === "PATCH" && id)) {
      const input = await body(req);
      const keys = req.method === "POST" ? ["parentId", "kind", "title", "icon", "markdown", "database"] :
        ["parentId", "position", "title", "icon", "markdown", "database", "databaseRevision", "private", "revision"];
      if (Object.keys(input).some(k => !keys.includes(k))) throw new WriteError(400, "Invalid page field");
      if (id && input.markdown !== undefined && input.revision === undefined)
        input.revision = get(owner, id).revision;
      const saved = await mutate(owner, "page", id || null, input);
      return json(get(owner, saved.id));
    }
    if (id && req.method === "DELETE") return json(remove(owner, id));
    if (req.method !== "GET") return;
    if (id && id !== "graph") return json(get(owner, id));
    const pages = all(owner);
    const bookmark = (id: string) => {
      const b = library.document(owner, "bookmark", id)?.detail;
      if (b && "plugin" in b) return { id, plugin: b.plugin, title: b.title || b.text.split(/\s+/).slice(0, 8).join(" ") };
    };
    if (id === "graph") return json(pageGraph(pages, url.searchParams.get("bookmarks") === "true"
      ? ids => ids.flatMap(id => bookmark(id) ?? []) : undefined));
    const found = filterPages(pages, Object.fromEntries(url.searchParams));
    const names = new Map(pages.map(p => ["page:" + encode(p.id), p.title || "Untitled"]));
    return json(found.map(p => library.pageSummary(owner, p, names)));
  };
}
