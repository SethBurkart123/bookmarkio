import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AppEvent, Page, PageSummary } from "../src/contracts";
import { pages } from "../src/pages";
import { serve, type Deps } from "../src/server";
import { subscribe } from "../src/store";

const server = serve({} as Deps, 0);
afterAll(() => server.stop());
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(server.url + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { status: res.status, json: await res.json() };
};
const create = async (body: object): Promise<Page> => (await call("POST", "/api/pages", body)).json;
const titles = async (query = "") => ((await call("GET", `/api/pages${query}`)).json as PageSummary[]).map((p) => p.title);

const clear = () => pages.list().filter((p) => !p.parentId).forEach((p) => pages.delete(p.id));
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
  expect(await titles("?q=READING")).toEqual(["Reading list", "Ideas"]);
  expect(await titles("?q=zzz")).toEqual([]);
  expect(await titles("?bookmark=x:1")).toEqual(["Reading list"]);
  expect(await titles(`?bookmark=${encodeURIComponent("a b:2")}`)).toEqual(["Ideas"]);
  expect(await titles("?bookmark=y:1")).toEqual(["Compact"]);
  clear();
});

test("MCP page tools", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const tool = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const page = await tool("create_page", { title: "From MCP", markdown: "[[bookmark:x:1]]" });
  const child = await tool("create_page", { title: "Child", parentId: page.id });
  expect((await tool("list_pages", { query: "mcp" })).map((p: PageSummary) => p.id)).toEqual([page.id]);
  expect(await tool("update_page", { id: child.id, parentId: null, markdown: "moved" })).toMatchObject({ title: "Child", markdown: "moved" });
  expect(await tool("read_page", { id: child.id })).not.toHaveProperty("parentId");
  expect(await tool("delete_page", { id: page.id })).toEqual({ ids: [page.id] });
  expect((await client.callTool({ name: "read_page", arguments: { id: page.id } })).isError).toBe(true);
  pages.delete(child.id);
  await client.close();
});
