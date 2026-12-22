import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keyed } from "./mcp";
import type { AppEvent, Bookmark, Page, PageGraph, PageSummary } from "../src/contracts";
import { pages } from "../src/pages";
import { serve, type Deps } from "../src/server";
import { store, subscribe } from "../src/store";

const server = serve({} as Deps, 0);
afterAll(() => server.stop());
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(server.url + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { status: res.status, json: await res.json() };
};
const create = async (body: object): Promise<Page> => (await call("POST", "/api/pages", body)).json;
const titles = async (query = "") => ((await call("GET", `/api/pages${query}`)).json as PageSummary[]).map((p) => p.title);

const clear = () => pages.list().filter((p) => !p.parentId).forEach((p) => pages.delete(p.id));
clear(); // other files share this store
const events: AppEvent[] = [];
subscribe((e) => events.push(e));

test("pages nest, list parents before children with siblings in order, and summaries leave out markdown", async () => {
  const a = await create({ title: "A", icon: "📁" });
  const b = await create({ title: "B" });
  const a1 = await create({ title: "A1", parentId: a.id, markdown: "# hi" });
  const a2 = await create({ title: "A2", parentId: a.id });
  await create({ title: "A1x", parentId: a1.id });
  expect([a.position, b.position, a1.position, a2.position]).toEqual([1, 2, 1, 2]);
  expect(await titles()).toEqual(["A", "A1", "A1x", "A2", "B"]);
  expect((await call("GET", "/api/pages")).json[0]).not.toHaveProperty("markdown");
  expect((await call("GET", `/api/pages/${a1.id}`)).json).toMatchObject({ title: "A1", markdown: "# hi", parentId: a.id });
  expect((await call("POST", "/api/pages", { parentId: "nope" })).status).toBe(400);
  expect((await call("POST", "/api/pages", { title: 5 })).status).toBe(400);
  clear();
});

test("PATCH edits, clears, moves, and refuses a move under itself", async () => {
  const a = await create({ title: "A", icon: "📁" });
  const b = await create({ title: "B" });
  const child = await create({ parentId: a.id });
  const grandchild = await create({ parentId: child.id });
  const patch = (id: string, body: object) => call("PATCH", `/api/pages/${id}`, body);

  const edited = (await patch(a.id, { title: "A!", markdown: "text", icon: null })).json;
  expect(edited).toMatchObject({ id: a.id, title: "A!", markdown: "text", position: a.position });
  expect(edited.icon).toBeUndefined();
  expect((await patch(child.id, { parentId: b.id })).json).toMatchObject({ parentId: b.id, position: 1 });
  expect((await patch(child.id, { parentId: null })).json).toMatchObject({ position: 3 });
  expect((await patch(child.id, { parentId: null })).json.parentId).toBeUndefined();
  expect((await patch(child.id, { parentId: child.id })).status).toBe(400);
  expect((await patch(child.id, { parentId: grandchild.id })).status).toBe(400);
  expect((await patch(child.id, { parentId: "nope" })).status).toBe(400);
  expect((await patch(b.id, { position: 0.5 })).json.position).toBe(0.5);
  expect(await titles()).toEqual(["B", "A!", "", ""]);
  expect((await patch("nope", { title: "x" })).status).toBe(404);
  clear();
});

test("DELETE removes the subtree in one event; unknown ids are 404", async () => {
  const a = await create({ title: "A" });
  const b = await create({ title: "B", parentId: a.id });
  const c = await create({ title: "C", parentId: b.id });
  const keep = await create({ title: "Keep" });
  events.length = 0;
  expect((await call("DELETE", `/api/pages/${a.id}`)).json).toEqual({ ids: [a.id, b.id, c.id] });
  expect(events).toEqual([{ type: "page.deleted", ids: [a.id, b.id, c.id] }]);
  expect(await titles()).toEqual(["Keep"]);
  expect((await call("GET", `/api/pages/${b.id}`)).status).toBe(404);
  expect((await call("DELETE", `/api/pages/${a.id}`)).status).toBe(404);
  pages.delete(keep.id);
});

test("creates and edits emit page summaries", async () => {
  events.length = 0;
  const p = await create({ title: "E", markdown: "body" });
  await call("PATCH", `/api/pages/${p.id}`, { title: "E2" });
  expect(events).toEqual([
    { type: "page", page: expect.objectContaining({ id: p.id, title: "E" }) },
    { type: "page", page: expect.objectContaining({ id: p.id, title: "E2" }) },
  ]);
  expect(events[0]).not.toHaveProperty("page.markdown");
  pages.delete(p.id);
});

test("q finds title matches first, then text; bookmark finds pages that reference it", async () => {
  await create({ title: "Ideas", markdown: "about reading and [[bookmark:a%20b:2]] inline, not plain bookmark:x:1]]" });
  await create({ title: "Reading list", markdown: "see ![[bookmark:x:1]]" });
  await create({ title: "Other", markdown: "[[bookmark:x:10]]" });
  await create({ title: "Compact", markdown: "![[bookmark:y:1|compact]]" });
  await create({ title: "Sized", markdown: "![[bookmark:y:2|480]]" });
  expect(await titles("?q=READING")).toEqual(["Reading list", "Ideas"]);
  expect(await titles("?q=zzz")).toEqual([]);
  expect(await titles("?bookmark=x:1")).toEqual(["Reading list"]);
  expect(await titles(`?bookmark=${encodeURIComponent("a b:2")}`)).toEqual(["Ideas"]);
  expect(await titles("?bookmark=y:1")).toEqual(["Compact"]);
  expect(await titles("?bookmark=y:2")).toEqual(["Sized"]);
  clear();
});

test("folders hold children and no document, move like pages, match q by title, and delete with their subtree", async () => {
  const folder = await create({ kind: "folder", title: "Projects" });
  const inner = await create({ kind: "folder", title: "Inner", parentId: folder.id });
  const page = await create({ title: "Plan", parentId: inner.id, markdown: "text" });
  expect(folder).toMatchObject({ kind: "folder", markdown: "" });
  expect((await call("GET", "/api/pages")).json).toEqual([
    expect.objectContaining({ title: "Projects", kind: "folder", excerpt: "" }),
    expect.objectContaining({ title: "Inner", kind: "folder" }),
    expect.objectContaining({ title: "Plan", excerpt: "text" }),
  ]);
  expect((await call("GET", "/api/pages")).json[2]).not.toHaveProperty("kind");
  expect((await call("POST", "/api/pages", { kind: "folder", markdown: "x" })).status).toBe(400);
  expect((await call("POST", "/api/pages", { kind: "page" })).status).toBe(400);
  const patch = (id: string, body: object) => call("PATCH", `/api/pages/${id}`, body);
  expect((await patch(folder.id, { markdown: "" })).status).toBe(400);
  expect((await patch(folder.id, { title: "P" })).json).toMatchObject({ kind: "folder", title: "P" });
  expect((await patch(page.id, { kind: "folder" })).status).toBe(400);
  expect((await patch(folder.id, { parentId: page.id })).status).toBe(400);
  expect((await patch(inner.id, { parentId: null })).json).toMatchObject({ kind: "folder", position: 2 });
  expect(await titles("?q=inn")).toEqual(["Inner"]);
  expect((await call("DELETE", `/api/pages/${inner.id}`)).json).toEqual({ ids: [inner.id, page.id] });
  clear();
});

test("excerpt is the plain text as the editor shows it: inline references by name, block ones dropped", async () => {
  const bookmark = (id: string, text: string, title?: string): Bookmark => ({
    id, accountId: "exc", plugin: "exc", externalId: id, url: "https://x/", text, title, savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [],
  });
  store.saveBookmark(bookmark("exc:1 a", "", "Saved post"));
  store.saveBookmark(bookmark("exc:2", "first words of a long post text here and more beyond eight"));
  const target = await create({ title: "Plans" });
  const untitled = await create({});
  const excerpt = async (markdown: string) => {
    const { id } = await create({ markdown });
    return pages.list().find((p) => p.id === id)!.excerpt;
  };
  expect(await excerpt("# Title\n\n- **bold** and _em_ in snake_case\n> quote with [a link](https://x) and ![img](https://y)")).toBe(
    "Title bold and em in snake_case quote with a link and",
  );
  const refs = [
    `Cancellation gets its own page: [[page:${target.id}]]. See [[bookmark:exc:1%20a]], [[bookmark:exc:2]] and [[creator:x:Ada%20L]].`,
    `[[page:${target.id}]]`,
    "![[bookmark:exc:1%20a|compact]]",
    `Gone: [[page:nope]] and [[bookmark:none]]. Blank: [[page:${untitled.id}]]`,
  ];
  expect(await excerpt(refs.join("\n"))).toBe(
    "Cancellation gets its own page: Plans. See Saved post, first words of a long post text here and Ada L. Gone: and. Blank: Untitled",
  );
  expect(await excerpt("```ts\nconst a = 1;\n```\n- [ ] todo")).toBe("const a = 1; todo");
  expect(await excerpt("| Day | Plan |\n| --- | :-- |\n| 1 | a \\| b |")).toBe("Day Plan 1 a \\| b");
  expect(await excerpt("word ".repeat(60))).toBe("word ".repeat(40).trim());
  clear();
});

test("page finds the pages that reference it, by exact encoded id", async () => {
  const target = await create({ title: "Target" });
  await create({ title: "Links", markdown: `see [[page:${target.id}]]` });
  await create({ title: "Near", markdown: `[[page:${target.id}x]] [[bookmark:${target.id}]] [[page:${target.id}` });
  await create({ title: "Spaced", markdown: "[[page:a%20b%5D]]" });
  expect(await titles(`?page=${target.id}`)).toEqual(["Links"]);
  expect(await titles(`?page=${encodeURIComponent("a b]")}`)).toEqual(["Spaced"]);
  expect(await titles("?page=a")).toEqual([]);
  clear();
});

test("graph: pages and distinct references between existing pages; bookmarks on request", async () => {
  const bookmark = (n: number, title?: string): Bookmark => ({
    id: `graph:${n} x`, accountId: "graph", plugin: "graph", externalId: String(n), url: `https://x/${n}`, text: `text ${n}`, title, savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [],
  });
  store.saveBookmark(bookmark(1, "One"));
  store.saveBookmark(bookmark(2));
  const folder = await create({ kind: "folder", title: "F" });
  const a = await create({ title: "A", parentId: folder.id });
  const b = await create({ title: "B", icon: "📁", parentId: a.id });
  await call("PATCH", `/api/pages/${a.id}`, {
    markdown: `[[page:${b.id}]] [[page:${b.id}]] [[page:${a.id}]] [[page:${folder.id}]] [[page:gone]] [[bookmark:graph:1%20x]] ![[bookmark:graph:2%20x|compact]] [[bookmark:graph:9]] [[bookmark:%E0]]`,
  });
  await call("PATCH", `/api/pages/${b.id}`, { markdown: `![[bookmark:graph:1%20x]] [[page:${a.id}]]` });
  const graph = async (q = ""): Promise<PageGraph> => (await call("GET", `/api/pages/graph${q}`)).json;
  expect(await graph()).toEqual({
    nodes: [
      { kind: "page", id: a.id, title: "A" },
      { kind: "page", id: b.id, title: "B", icon: "📁" },
    ],
    edges: [
      { from: a.id, to: b.id, kind: "page" },
      { from: b.id, to: a.id, kind: "page" },
    ],
  });
  const full = await graph("?bookmarks=true");
  expect(full.nodes.slice(2)).toEqual([
    { kind: "bookmark", id: "graph:1 x", title: "One", plugin: "graph" },
    { kind: "bookmark", id: "graph:2 x", title: "text 2", plugin: "graph" },
  ]);
  expect(full.edges.slice(2)).toEqual([
    { from: a.id, to: "graph:1 x", kind: "bookmark" },
    { from: a.id, to: "graph:2 x", kind: "bookmark" },
    { from: b.id, to: "graph:1 x", kind: "bookmark" },
  ]);
  clear();
});

test("MCP page tools", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url));
  const tool = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const page = await tool("create_page", { title: "From MCP", markdown: "[[bookmark:x:1]]" });
  const child = await tool("create_page", { title: "Child", parentId: page.id });
  expect((await tool("list_pages", { query: "mcp" })).map((p: PageSummary) => p.id)).toEqual([page.id]);
  expect(await tool("update_page", { id: child.id, parentId: null, markdown: "moved", revision: child.revision })).toMatchObject({ title: "Child", markdown: "moved" });
  expect(await tool("read_page", { id: child.id })).not.toHaveProperty("parentId");
  const folder = await tool("create_page", { kind: "folder", title: "MCP folder", parentId: page.id });
  expect((await tool("list_pages", { query: "mcp" })).map((p: PageSummary) => p.kind)).toEqual([undefined, "folder"]);
  expect((await tool("page_graph", {})).nodes.map((n: PageGraph["nodes"][number]) => n.id)).toEqual([page.id, child.id]);
  expect(await tool("delete_page", { id: page.id })).toEqual({ ids: [page.id, folder.id] });
  expect((await client.callTool({ name: "read_page", arguments: { id: page.id } })).isError).toBe(true);
  pages.delete(child.id);
  await client.close();
});
