import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { connections } from "../src/connections";
import type { Grant, Page } from "../src/contracts";
import { pages } from "../src/pages";
import { paths } from "../src/paths";
import { serve, type Deps } from "../src/server";
import { db, store } from "../src/store";
import { ADMIN, keyed } from "./mcp";

await Bun.write(join(paths.plugins, "web.ts"), `export { default } from "${join(import.meta.dir, "../plugins/web.ts")}";`);
const site = Bun.serve({ port: 0, fetch: () => new Response("<title>Fixture</title>", { headers: { "Content-Type": "text/html" } }) });
const deps = { media: { save: async () => {} }, index: { upsert: async () => {}, search: async () => [] } } as unknown as Deps;
const server = serve(deps, 0);
afterAll(() => (server.stop(), site.stop()));

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(server.url + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { status: res.status, json: await res.json() };
};
const none = { read: false, create: false, edit: false };
const grant = (g: { bookmarks?: Partial<Grant["bookmarks"]>; notes?: Partial<Grant["notes"]> }): Grant => ({
  bookmarks: { ...none, ...g.bookmarks },
  notes: { ...none, delete: false, ...g.notes },
  admin: false,
});
const connect = async (g: Grant, key?: string) => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url, g, key));
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as any;
    return r.isError ? { error: r.content[0].text as string } : JSON.parse(r.content[0].text);
  };
  return { tool, names: async () => (await client.listTools()).tools.map((t) => t.name).sort(), close: () => client.close() };
};

test("/mcp refuses a missing, unknown, rotated or revoked key; a key is shown once and never listed", async () => {
  const post = (key?: string) => fetch(server.url + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(key && { Authorization: `Bearer ${key}` }) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  expect((await post()).status).toBe(401);
  expect((await post("bmk_nope")).status).toBe(401);

  const created = await call("POST", "/api/connections", { name: "Claude", grant: grant({ notes: { read: true } }) });
  const { connection, key } = created.json;
  expect(key).toMatch(/^bmk_[\w-]{43}$/);
  expect((await post(key)).status).toBe(200);
  const listed = (await call("GET", "/api/connections")).json;
  expect(JSON.stringify(listed)).not.toContain(key);
  expect(listed.find((c: any) => c.id === connection.id)).toMatchObject({ name: "Claude", lastUsedAt: expect.any(String) });

  const rotated = (await call("POST", `/api/connections/${connection.id}/rotate`)).json.key;
  expect((await post(key)).status).toBe(401);
  expect((await post(rotated)).status).toBe(200);
  expect((await call("DELETE", `/api/connections/${connection.id}`)).status).toBe(200);
  expect((await post(rotated)).status).toBe(401);

  expect((await call("POST", "/api/connections", { name: "", grant: ADMIN })).status).toBe(400);
  expect((await call("POST", "/api/connections", { name: "x", grant: { ...ADMIN, extra: true } })).status).toBe(400);
  expect((await call("POST", "/api/connections", { name: "x", grant: ADMIN })).status).toBe(200);
  const cross = await fetch(server.url + "/api/connections", { method: "POST", headers: { Origin: "https://evil.test" }, body: "{}" });
  expect(cross.status).toBe(403);
});

test("tools follow the grant; an edited grant applies to the next request", async () => {
  const { json } = await call("POST", "/api/connections", { name: "scoped", grant: grant({ bookmarks: { read: true }, notes: { read: true } }) });
  const ai = await connect(json.connection.grant, json.key);
  expect(await ai.names()).toEqual(["list_bookmarks", "list_pages", "page_graph", "query_database", "read_bookmark", "read_page"]);
  expect((await ai.tool("browser_probe", { url: "https://example.org" })).error).toContain("not found");
  await call("PATCH", `/api/connections/${json.connection.id}`, { grant: grant({ bookmarks: { create: true } }) });
  expect(await ai.names()).toEqual(["add_bookmark"]);
  await ai.close();

  const admin = await connect(ADMIN);
  expect(await admin.names()).toContain("browser_probe");
  await admin.close();
});

test("private pages and everything under them stay hidden from connections, in reads, search, graphs, excerpts, moves and deletes", async () => {
  const shared = pages.create({ kind: "folder", title: "Shared" });
  const secret = pages.create({ kind: "folder", title: "Secret" });
  pages.update(secret.id, { private: true });
  const inner = pages.create({ parentId: secret.id, title: "Inner secret", markdown: "needle" });
  const deep = pages.create({ parentId: inner.id, title: "Deep secret", markdown: "needle" });
  const open = pages.create({ parentId: shared.id, title: "Open", markdown: `See [[page:${inner.id}]] and [[bookmark:conn:1]] needle` });
  store.saveBookmark({ id: "conn:1", accountId: "conn", plugin: "conn", externalId: "1", url: "https://x.test/1", title: "Bookmark title", text: "", savedAt: "2026-01-01", attachments: [], meta: {}, collections: [], tags: ["mine"] });

  const reader = await connect(grant({ notes: { read: true } }));
  const mine = new Set([shared, secret, inner, deep, open].map((p) => p.id));
  const ids = (list: { id: string }[]) => list.map((p) => p.id).filter((id) => mine.has(id)); // other test files share the database
  expect(ids(await reader.tool("list_pages"))).toEqual([shared.id, open.id]);
  expect(ids(await reader.tool("list_pages", { query: "needle" }))).toEqual([open.id]);
  expect((await reader.tool("read_page", { id: deep.id })).error).toContain("Unknown page");
  const graph = await reader.tool("page_graph", { bookmarks: true });
  expect(graph).toEqual({ nodes: [{ kind: "page", id: open.id, title: "Open" }], edges: [] });
  // The excerpt names neither the private page nor, without bookmark read, the bookmark.
  expect((await reader.tool("list_pages")).find((p: any) => p.id === open.id).excerpt).toBe("See and needle");
  await reader.close();

  const editor = await connect(grant({ notes: { read: [shared.id], create: [shared.id], edit: [shared.id], delete: [shared.id] } }));
  expect((await editor.tool("create_page", { title: "Top" })).error).toContain("Outside");
  expect((await editor.tool("create_page", { parentId: secret.id })).error).toContain("Unknown parent");
  const made = await editor.tool("create_page", { parentId: shared.id, title: "Made" });
  mine.add(made.id);
  expect((await editor.tool("update_page", { id: made.id, parentId: secret.id, revision: made.revision })).error).toContain("Unknown parent");
  expect((await editor.tool("update_page", { id: made.id, parentId: null, revision: made.revision })).error).toContain("Outside");
  expect((await editor.tool("update_page", { id: inner.id, title: "x", revision: 1 })).error).toContain("Unknown page");
  // The shared folder's own parent is hidden from a connection limited to it, so it stands at the top of its view.
  expect(ids(await editor.tool("list_pages"))).toEqual([shared.id, open.id, made.id]);
  // A private page moved under the shared folder by the app stays private, and the folder can no longer be deleted by the connection.
  pages.update(inner.id, { parentId: shared.id, private: true });
  expect(ids(await editor.tool("list_pages"))).toEqual([shared.id, open.id, made.id]);
  expect((await editor.tool("delete_page", { id: shared.id })).error).toContain("private pages");
  expect(pages.get(inner.id).title).toBe("Inner secret");
  expect(await editor.tool("delete_page", { id: made.id })).toEqual({ ids: [made.id] });
  await editor.close();

  const admin = await connect(ADMIN);
  expect(ids(await admin.tool("list_pages", { query: "needle" }))).toEqual([open.id, inner.id, deep.id]);
  await admin.close();
  for (const p of [shared, secret]) pages.delete(p.id);
  db.query("DELETE FROM bookmarks WHERE id = 'conn:1'").run();
});

test("scopes apart: read every page, create and edit only in an inbox, with hidden pages masked in what the connection reads", async () => {
  const research = pages.create({ kind: "folder", title: "Research" });
  const inbox = pages.create({ parentId: research.id, kind: "folder", title: "Inbox" });
  const other = pages.create({ parentId: research.id, title: "Other", markdown: "other" });
  const secret = pages.create({ title: "Secret" });
  pages.update(secret.id, { private: true });
  const note = pages.create({ parentId: inbox.id, title: "Note", markdown: `See [[page:${secret.id}]], ![[page:${secret.id}|compact]] and [[page:${other.id}]]` });
  const ai = await connect(grant({ notes: { read: true, create: [inbox.id], edit: [inbox.id] } }));
  expect(await ai.names()).toEqual(["create_page", "list_pages", "page_graph", "query_database", "read_page", "update_page"]);

  const listed = (await ai.tool("list_pages")).map((p: any) => p.id);
  expect(listed).toEqual(expect.arrayContaining([research.id, inbox.id, other.id, note.id]));
  expect(listed).not.toContain(secret.id);
  expect((await ai.tool("create_page", { parentId: other.id, title: "x" })).error).toContain("Outside");
  expect((await ai.tool("create_page", { title: "x" })).error).toContain("Outside");
  expect((await ai.tool("update_page", { id: other.id, title: "x", revision: other.revision })).error).toContain("Outside");
  // A move needs edit on both ends.
  expect((await ai.tool("update_page", { id: note.id, parentId: other.id, revision: note.revision })).error).toContain("Outside");
  expect(pages.get(note.id).parentId).toBe(inbox.id);

  // The private page's id never reaches the connection, not by reading and not by searching for it.
  const read = await ai.tool("read_page", { id: note.id });
  expect(read.markdown).toBe(`See [[page:private-1]], ![[page:private-1|compact]] and [[page:${other.id}]]`);
  expect(await ai.tool("list_pages", { query: secret.id.slice(0, 8) })).toEqual([]);
  // An edit of what it read puts the private reference back.
  const edited = await ai.tool("update_page", { id: note.id, markdown: `${read.markdown} and [[page:private-1]]`, revision: read.revision });
  expect(edited.markdown).toBe(`${read.markdown} and [[page:private-1]]`);
  expect(pages.get(note.id).markdown).toBe(`See [[page:${secret.id}]], ![[page:${secret.id}|compact]] and [[page:${other.id}]] and [[page:${secret.id}]]`);

  const made = await ai.tool("create_page", { parentId: inbox.id, title: "Made" });
  expect(made).toMatchObject({ parentId: inbox.id, title: "Made" });
  // A private page inside the subtree keeps it in place.
  pages.update(secret.id, { parentId: made.id });
  expect((await ai.tool("update_page", { id: made.id, parentId: note.id, revision: made.revision })).error).toContain("private pages");
  await ai.close();

  // Create-only gets back what its next edit needs, nothing it may not read.
  const writer = await connect(grant({ notes: { create: [inbox.id] } }));
  const blind = await writer.tool("create_page", { parentId: inbox.id, title: "Blind" });
  expect(Object.keys(blind).sort()).toEqual(["id", "revision"]);
  await writer.close();

  // Delete reaches only its own scope.
  const deleter = await connect(grant({ notes: { delete: [inbox.id] } }));
  expect((await deleter.tool("delete_page", { id: other.id })).error).toContain("Unknown page");
  expect((await deleter.tool("delete_page", { id: blind.id })).ids).toEqual([blind.id]);
  await deleter.close();
  pages.delete(research.id); // the secret moved under it
});

test("a grant stored with one page list for every operation keeps it for each", async () => {
  const shared = pages.create({ kind: "folder", title: "Legacy" });
  const { connection, key } = connections.create("legacy", grant({}));
  const old = { ...connection, grant: { ...connection.grant, notes: { read: true, create: true, edit: false, delete: false, pages: [shared.id] } } };
  db.query("UPDATE connections SET doc = ? WHERE id = ?").run(JSON.stringify(old), connection.id);
  expect(connections.list().find((c) => c.id === connection.id)!.grant.notes).toEqual({ read: [shared.id], create: [shared.id], edit: false, delete: false });
  const ai = await connect(old.grant as Grant, key);
  expect(await ai.names()).toEqual(["create_page", "list_pages", "page_graph", "query_database", "read_page"]);
  expect((await ai.tool("create_page", { title: "Top" })).error).toContain("Outside");
  await ai.close();
  connections.remove(connection.id);
  pages.delete(shared.id);
});

test("an edit naming an old revision is refused and changes nothing; app edits without one still save", async () => {
  const page = pages.create({ title: "Draft", markdown: "v1" });
  const ai = await connect(grant({ notes: { read: true, edit: true } }));
  const read = await ai.tool("read_page", { id: page.id });
  expect((await call("PATCH", `/api/pages/${page.id}`, { markdown: "user typed" })).status).toBe(200);
  expect((await ai.tool("update_page", { id: page.id, markdown: "ai v2", revision: read.revision })).error).toContain(`it is at revision ${read.revision + 1}`);
  expect(pages.get(page.id).markdown).toBe("user typed");
  expect((await ai.tool("update_page", { id: page.id, markdown: "ai v2" })).error).toBeDefined(); // revision is required
  const fresh = await ai.tool("read_page", { id: page.id });
  expect(await ai.tool("update_page", { id: page.id, markdown: "ai v2", revision: fresh.revision })).toMatchObject({ markdown: "ai v2", revision: fresh.revision + 1 });
  expect((await call("PATCH", `/api/pages/${page.id}`, { title: "t", revision: 0 })).status).toBe(409);
  await ai.close();
  pages.delete(page.id);
});

test("save-only, edit-only and bookmark-only callers see nothing beyond their grant", async () => {
  const url = `http://127.0.0.1:${site.port}/connections`;
  const saver = await connect(grant({ bookmarks: { create: true } }));
  const saved = await saver.tool("add_bookmark", { url, tags: ["first"] });
  expect(saved).toEqual({ id: `web:${url}`, url });
  store.saveBookmark({ ...store.bookmark(saved.id)!, note: "private thought" });
  // Saving it again neither shows nor changes what is stored.
  expect(await saver.tool("add_bookmark", { url, tags: ["second"], note: "overwrite" })).toEqual({ id: saved.id, url });
  expect(store.bookmark(saved.id)).toMatchObject({ tags: ["first"], note: "private thought" });
  await saver.close();

  const tagger = await connect(grant({ bookmarks: { edit: true } }));
  expect(await tagger.tool("tag_bookmarks", { ids: [saved.id], add: ["x"] })).toEqual([{ id: saved.id }]);
  await tagger.close();

  const bookmarksOnly = await connect(grant({ bookmarks: { read: true } }));
  expect(await bookmarksOnly.names()).toEqual(["list_bookmarks", "read_bookmark"]);
  await bookmarksOnly.close();
  db.query("DELETE FROM bookmarks WHERE id = ?").run(saved.id);
});
