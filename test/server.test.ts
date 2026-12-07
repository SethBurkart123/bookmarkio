import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_MEDIA_POLICY, type Access, type Account, type Bookmark, type Capture, type Facets, type Media, type SearchIndex, type Sync } from "../src/contracts";
import { paths } from "../src/paths";
import { serve } from "../src/server";
import { store } from "../src/store";

const contracts = join(import.meta.dir, "../src/contracts.ts");
const plugin = (id: string, render: string) => `import { html } from "${contracts}";
export default { id: "${id}", name: "${id.toUpperCase()}", loginUrl: "https://${id}.test/login", feeds: () => [], async *sync() {}, render(b, view) { ${render} } };`;
await Bun.write(join(paths.plugins, "srv.ts"), plugin("srv", "return html`<p class=${view}>${b.text}</p>`;"));
await Bun.write(join(paths.plugins, "srvbad.ts"), plugin("srvbad", 'throw new Error("boom");'));

let finishSignIn = () => {};
const access = {
  signIn: mock((_id: string, _url: string) => new Promise<void>((done) => (finishSignIn = done))),
  withPage: mock(),
  capture: mock(async () => ({ dir: "/c", html: "/c/page.html", screenshot: "/c/shot.png", responses: [] }) satisfies Capture),
  deleteProfile: mock(async (_id: string) => {}),
} as unknown as Access;
const media = { save: mock(), usage: mock(async () => ({})), delete: mock(async (_id?: string) => {}) } as unknown as Media;
let searchIds: string[] = [];
const index = { upsert: mock(), remove: mock(async (_id: string) => {}), search: mock(async () => searchIds) } as unknown as SearchIndex;
const sync = {
  start: mock(),
  run: mock(async (_id: string) => {}),
  test: mock(async () => ({ feeds: [], log: ["fake test"] })),
  log: mock(() => ["line 1"]),
} as unknown as Sync;

const server = serve({ access, media, index, sync }, 0);
afterAll(() => server.stop());
const api = (path: string, init?: RequestInit) => fetch(server.url + path, init);
const post = (path: string, body: unknown) => api(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

const bookmark = (accountId: string, plugin: string, n: number, text: string, collections: string[] = [], tags: string[] = []): Bookmark => ({
  id: `${accountId}:${n}`, accountId, plugin, externalId: String(n), url: `https://x/${n}`, text, savedAt: `2026-01-0${n}T00:00:00Z`, attachments: [], meta: {}, collections, tags,
});
const ids = async (path: string) => ((await (await api(path)).json()) as Bookmark[]).map((b) => b.id);

test("host and origin checks", async () => {
  expect((await api("/api/health")).status).toBe(200);
  expect((await api("/api/health", { headers: { Host: "evil.test" } })).status).toBe(403);
  expect((await api("/api/health", { headers: { Origin: "http://evil.test" } })).status).toBe(403);
  expect((await api("/api/health", { headers: { Origin: server.url } })).status).toBe(200);
});

test("creating an account signs in, then goes idle and syncs", async () => {
  const res = await post("/api/accounts", { plugin: "srv" });
  expect(await res.json()).toMatchObject({ id: "srv", profile: "default", status: "needs_auth", enabled: true });
  await Bun.sleep(20); // the window opens once signIn has loaded the plugin, which can finish after the response
  expect(access.signIn).toHaveBeenCalledWith("default", "https://srv.test/login");
  finishSignIn();
  await Bun.sleep(20);
  expect(store.account("srv")?.status).toBe("idle");
  expect(sync.run).toHaveBeenCalledWith("srv");
  // One profile per plugin per account: a second srv account moves on, the first srvbad account shares "default".
  expect(await (await post("/api/accounts", { plugin: "srv" })).json()).toMatchObject({ id: "srv-2", profile: "default-2" });
  expect(await (await post("/api/accounts", { plugin: "srvbad" })).json()).toMatchObject({ id: "srvbad", profile: "default" });
  for (const id of ["srv", "srv-2", "srvbad"]) store.deleteAccount(id); // frees "default" for e2e.test.ts, which shares this store
  expect((await post("/api/accounts", { plugin: "nope" })).status).toBe(400);
});

test("plugins list their login URL", async () => {
  expect(await (await api("/api/plugins")).json()).toContainEqual({ id: "srv", name: "SRV", loginUrl: "https://srv.test/login" });
});

test("PATCH sets media, enabled and feedsOff independently; switching an account back on syncs it", async () => {
  store.saveAccount({ id: "sw", plugin: "srv", profile: "sw", status: "idle", enabled: true });
  const patch = async (body: unknown) => {
    const res = await api("/api/accounts/sw", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    return res.ok ? res.json() : res.status;
  };
  const media = { ...DEFAULT_MEDIA_POLICY, videos: true };
  expect(await patch({ media })).toMatchObject({ media, enabled: true });
  expect(await patch({ feedsOff: ["likes", "gone-feed"] })).toMatchObject({ media, enabled: true, feedsOff: ["likes", "gone-feed"] });
  (sync.run as any).mockClear();
  expect(await patch({ enabled: false })).toMatchObject({ media, enabled: false, feedsOff: ["likes", "gone-feed"] });
  expect(sync.run).not.toHaveBeenCalled();
  const cleared = await patch({ enabled: true, media: null });
  expect(cleared).toMatchObject({ enabled: true, feedsOff: ["likes", "gone-feed"] });
  expect(cleared.media).toBeUndefined();
  expect(sync.run).toHaveBeenCalledWith("sw");
  expect(await patch({ enabled: "yes" })).toBe(400);
  expect(await patch({ feedsOff: "likes" })).toBe(400);
  expect(await patch({ media: { enabled: true } })).toBe(400);
  expect(store.account("sw")).toEqual(cleared);
});

test("bookmarks render through plugins, escape, fall back, and follow search order", async () => {
  store.saveAccount({ id: "feed", plugin: "srv", profile: "feed", status: "idle", enabled: true });
  store.saveBookmark(bookmark("feed", "srv", 1, "hi <script>x</script>"));
  store.saveBookmark(bookmark("feed", "srvbad", 2, "bad <b>"));
  const feed: any[] = await (await api("/api/bookmarks?plugin=srv")).json();
  expect(feed[0].html).toBe("<p class=card>hi &lt;script&gt;x&lt;/script&gt;</p>");
  const bad: any[] = await (await api("/api/bookmarks?plugin=srvbad")).json();
  expect(bad[0].html).toBe("<p>bad &lt;b&gt;</p>");
  searchIds = ["feed:1", "feed:2"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:1", "feed:2"]);
  searchIds = ["feed:2", "feed:1"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:2", "feed:1"]);
  expect((await (await api("/api/bookmarks?q=x&limit=1&offset=1")).json()).map((b: any) => b.id)).toEqual(["feed:1"]);
});

test("collection and tag filters, with and without q", async () => {
  store.saveBookmark(bookmark("flt", "srv", 1, "a", ["FltLikes"], ["flt-ui"]));
  store.saveBookmark(bookmark("flt", "srv", 2, "b", ["FltLikes", "FltSaved"], []));
  store.saveBookmark(bookmark("flt", "srv", 3, "c", ["FltSaved"], ["flt-ui"]));
  expect(await ids("/api/bookmarks?collection=FltLikes")).toEqual(["flt:2", "flt:1"]);
  expect(await ids("/api/bookmarks?tag=flt-ui")).toEqual(["flt:3", "flt:1"]);
  expect(await ids("/api/bookmarks?collection=FltSaved&tag=flt-ui")).toEqual(["flt:3"]);
  searchIds = ["flt:1", "flt:2", "flt:3"];
  expect(await ids("/api/bookmarks?q=x&collection=FltSaved")).toEqual(["flt:2", "flt:3"]);
  expect(await ids("/api/bookmarks?q=x&tag=flt-ui&limit=1&offset=1")).toEqual(["flt:3"]);
});

test("one bookmark renders its detail view; PATCH normalises tags, removes notes, re-indexes", async () => {
  store.saveBookmark({ ...bookmark("one", "srv", 1, "hello"), note: "old" });
  expect((await (await api("/api/bookmarks/one:1")).json()).html).toBe("<p class=detail>hello</p>");
  expect((await api("/api/bookmarks/one:404")).status).toBe(404);

  const patch = (body: unknown) => api("/api/bookmarks/one:1", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const saved = await (await patch({ tags: [" ui ", "ui", "", "apps"], note: "" })).json();
  expect(saved).toMatchObject({ tags: ["ui", "apps"] });
  expect(saved.note).toBeUndefined();
  expect(index.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ id: "one:1", tags: ["ui", "apps"] }));
  expect(await (await patch({ note: "new" })).json()).toMatchObject({ tags: ["ui", "apps"], note: "new" });
  expect(await (await api("/api/bookmarks/one:1")).json()).toMatchObject({ tags: ["ui", "apps"], note: "new" });
  expect((await patch({ tags: "ui" })).status).toBe(400);
  expect((await api("/api/bookmarks/one:404", { method: "PATCH", body: "{}" })).status).toBe(404);
});

test("facets count collections and tags, with plugin names", async () => {
  store.saveBookmark(bookmark("fct", "ghost", 1, "no plugin file", ["Saved"], ["fct-tag"]));
  const facets: Facets = await (await api("/api/facets")).json();
  expect(facets.plugins.find((p) => p.id === "ghost")).toEqual({ id: "ghost", name: "ghost", count: 1, collections: [{ name: "Saved", count: 1 }] });
  expect(facets.plugins.find((p) => p.id === "srv")).toMatchObject({ name: "SRV", collections: expect.arrayContaining([{ name: "FltLikes", count: 2 }]) });
  expect(facets.tags).toContainEqual({ name: "fct-tag", count: 1 });
});

test("events stream store changes", async () => {
  const controller = new AbortController();
  const res = await api("/api/events", { signal: controller.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  store.saveAccount({ id: "evt", plugin: "srv", profile: "evt", status: "idle", enabled: true });
  let text = "";
  while (!text.includes('"evt"')) text += (await reader.read()).value;
  expect(text).toContain('data: {"type":"account","account":{"id":"evt"');
  controller.abort();
});

test("media: traversal refused, ranges served", async () => {
  mkdirSync(join(paths.media, "acc"), { recursive: true });
  await Bun.write(join(paths.media, "acc/clip.bin"), "0123456789");
  await Bun.write(join(paths.media, "../secret.txt"), "secret");
  // %2e%2e is normalised away before routing (404); encoded slashes reach the handler (403).
  for (const path of ["/media/..%2fsecret.txt", "/media/acc/..%2f..%2fsecret.txt", "/media/%2e%2e/secret.txt"])
    expect([403, 404]).toContain((await api(path)).status);
  expect(await (await api("/media/acc/clip.bin")).text()).toBe("0123456789");
  const ranged = await api("/media/acc/clip.bin", { headers: { Range: "bytes=2-5" } });
  expect(ranged.status).toBe(206);
  expect(await ranged.text()).toBe("2345");
});

test("deleting an account removes everything; its profile goes with the last account in it", async () => {
  store.saveAccount({ id: "gone", plugin: "srv", profile: "shared", status: "idle", enabled: true });
  store.saveAccount({ id: "stays", plugin: "srvbad", profile: "shared", status: "idle", enabled: true });
  store.saveBookmark(bookmark("gone", "srv", 1, "a"));
  expect((await api("/api/accounts/gone", { method: "DELETE" })).status).toBe(200);
  expect(index.remove).toHaveBeenCalledWith("gone:1");
  expect(media.delete).toHaveBeenCalledWith("gone");
  expect(access.deleteProfile).not.toHaveBeenCalled();
  expect(store.account("gone")).toBeUndefined();
  expect((await api("/api/accounts/gone", { method: "DELETE" })).status).toBe(404);
  expect((await api("/api/accounts/stays", { method: "DELETE" })).status).toBe(200);
  expect(access.deleteProfile).toHaveBeenCalledWith("shared");
});

test("an account stored before shared profiles and switches keeps a profile named after its id and is on", async () => {
  store.saveAccount({ id: "legacy", plugin: "srv", status: "idle" } as Account);
  expect(store.account("legacy")).toMatchObject({ profile: "legacy", enabled: true });
  expect(((await (await api("/api/accounts")).json()) as Account[]).find((a) => a.id === "legacy")?.profile).toBe("legacy");
});

test("MCP tools over HTTP", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const text = (r: any) => JSON.parse(r.content[0].text);

  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(
    ["add_bookmark", "capture", "connect_account", "inspect_account", "install_plugin", "list_accounts", "list_bookmarks", "list_plugins", "list_sources", "read_plugin", "refresh_bookmark", "resume_account", "tag_bookmarks", "test_sync", "write_plugin"],
  );

  const source = plugin("srvnew", "return html`new`;");
  expect((await client.callTool({ name: "write_plugin", arguments: { id: "srvnew", source } })).isError).toBeFalsy();
  expect(text(await client.callTool({ name: "read_plugin", arguments: { id: "srvnew" } })).source).toBe(source);
  expect((await client.callTool({ name: "write_plugin", arguments: { id: "../x", source } })).isError).toBe(true);

  expect(text(await client.callTool({ name: "test_sync", arguments: { accountId: "feed" } }))).toEqual({ feeds: [], log: ["fake test"] });
  const inspected = text(await client.callTool({ name: "inspect_account", arguments: { accountId: "feed" } }));
  expect(inspected.pluginSource).toContain('id: "srv"');
  expect(inspected.log).toEqual(["line 1"]);

  store.saveBookmark(bookmark("mcp", "mcp", 1, "x".repeat(500), [], ["kept"]));
  store.saveBookmark(bookmark("mcp", "mcp", 2, "two"));
  store.saveBookmark(bookmark("mcp", "mcp", 3, "three"));
  const list = async (args: Record<string, unknown>) => text(await client.callTool({ name: "list_bookmarks", arguments: { plugin: "mcp", ...args } }));
  expect((await list({ untagged: true })).map((r: any) => r.id)).toEqual(["mcp:3", "mcp:2"]);
  expect((await list({ untagged: true, offset: 1 })).map((r: any) => r.id)).toEqual(["mcp:2"]);
  expect((await list({ tag: "kept" }))[0].text).toHaveLength(300);

  const tag = (args: Record<string, unknown>) => client.callTool({ name: "tag_bookmarks", arguments: args });
  expect(text(await tag({ ids: ["mcp:1", "mcp:2"], add: [" ai ", "ui"] }))).toEqual([{ id: "mcp:1", tags: ["kept", "ai", "ui"] }, { id: "mcp:2", tags: ["ai", "ui"] }]);
  expect(text(await tag({ ids: ["mcp:1"], remove: ["kept", "ai"] }))).toEqual([{ id: "mcp:1", tags: ["ui"] }]);
  expect(index.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mcp:1", tags: ["ui"] }));
  expect((await list({ untagged: true })).map((r: any) => r.id)).toEqual(["mcp:3"]);
  expect((await tag({ ids: ["mcp:3", "mcp:nope"], add: ["x"] })).isError).toBe(true);
  expect(store.bookmark("mcp:3")!.tags).toEqual([]);
  await client.close();
});

test("MCP: an agent adds a new platform end to end", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const listed = async (id: string) => (await call("list_plugins")).find((p: any) => p.id === id);

  await Bun.write(join(paths.plugins, "srvbroken.ts"), 'export default {\n  id: "srvbroken",,\n};');
  expect(await listed("srv")).toEqual({ id: "srv", name: "SRV", loginUrl: "https://srv.test/login", file: join(paths.plugins, "srv.ts"), loads: true });
  expect(await listed("srvbroken")).toMatchObject({ id: "srvbroken", loads: false, error: expect.stringContaining('line 2:19 Expected identifier but found ","') });
  rmSync(join(paths.plugins, "srvbroken.ts"));

  expect(await call("write_plugin", { id: "srvadd", source: plugin("srvadd", "return html`a`;") })).toMatchObject({ file: join(paths.personal, "srvadd.ts") });
  expect(await listed("srvadd")).toMatchObject({ name: "SRVADD", loginUrl: "https://srvadd.test/login", loads: true });

  expect(await call("connect_account", { plugin: "srvadd" })).toEqual({ id: "srvadd", plugin: "srvadd", profile: "default", status: "needs_auth", enabled: true });
  expect(access.signIn).toHaveBeenLastCalledWith("default", "https://srvadd.test/login");
  finishSignIn();
  await Bun.sleep(20);
  expect((await call("list_accounts")).find((a: Account) => a.id === "srvadd")).toMatchObject({ status: "idle" });

  expect(await call("test_sync", { accountId: "srvadd" })).toEqual({ feeds: [], log: ["fake test"] });
  (sync.run as any).mockClear();
  expect(await call("resume_account", { accountId: "srvadd" })).toMatchObject({ id: "srvadd", status: "idle" });
  expect(sync.run).toHaveBeenCalledWith("srvadd");
  store.deleteAccount("srvadd"); // frees "default" for e2e.test.ts
  await client.close();
});
