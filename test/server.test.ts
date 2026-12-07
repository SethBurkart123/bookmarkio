import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Access, Bookmark, Capture, Media, SearchIndex, Sync } from "../src/contracts";
import { paths } from "../src/paths";
import { serve } from "../src/server";
import { store } from "../src/store";

const contracts = join(import.meta.dir, "../src/contracts.ts");
const plugin = (id: string, render: string) => `import { html } from "${contracts}";
export default { id: "${id}", name: "${id}", loginUrl: "https://${id}.test/login", async *sync() {}, render(b) { ${render} } };`;
await Bun.write(join(paths.plugins, "srv.ts"), plugin("srv", "return html`<p class=srv>${b.text}</p>`;"));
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
  test: mock(async () => ({ items: [], log: ["fake test"] })),
  log: mock(() => ["line 1"]),
} as unknown as Sync;

const server = serve({ access, media, index, sync }, 0);
afterAll(() => server.stop());
const api = (path: string, init?: RequestInit) => fetch(server.url + path, init);
const post = (path: string, body: unknown) => api(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

const bookmark = (accountId: string, plugin: string, n: number, text: string): Bookmark => ({
  id: `${accountId}:${n}`, accountId, plugin, externalId: String(n), url: `https://x/${n}`, text, savedAt: `2026-01-0${n}T00:00:00Z`, attachments: [], meta: {},
});

test("host and origin checks", async () => {
  expect((await api("/api/health")).status).toBe(200);
  expect((await api("/api/health", { headers: { Host: "evil.test" } })).status).toBe(403);
  expect((await api("/api/health", { headers: { Origin: "http://evil.test" } })).status).toBe(403);
  expect((await api("/api/health", { headers: { Origin: server.url } })).status).toBe(200);
});

test("creating an account signs in, then goes idle and syncs", async () => {
  const res = await post("/api/accounts", { plugin: "srv" });
  expect(await res.json()).toMatchObject({ id: "srv", status: "needs_auth" });
  expect(access.signIn).toHaveBeenCalledWith("srv", "https://srv.test/login");
  finishSignIn();
  await Bun.sleep(20);
  expect(store.account("srv")?.status).toBe("idle");
  expect(sync.run).toHaveBeenCalledWith("srv");
  expect(await (await post("/api/accounts", { plugin: "srv" })).json()).toMatchObject({ id: "srv-2" });
  expect((await post("/api/accounts", { plugin: "nope" })).status).toBe(400);
});

test("bookmarks render through plugins, escape, fall back, and follow search order", async () => {
  store.saveAccount({ id: "feed", plugin: "srv", status: "idle" });
  store.saveBookmark(bookmark("feed", "srv", 1, "hi <script>x</script>"));
  store.saveBookmark(bookmark("feed", "srvbad", 2, "bad <b>"));
  const feed: any[] = await (await api("/api/bookmarks?plugin=srv")).json();
  expect(feed[0].html).toBe("<p class=srv>hi &lt;script&gt;x&lt;/script&gt;</p>");
  const bad: any[] = await (await api("/api/bookmarks?plugin=srvbad")).json();
  expect(bad[0].html).toBe("<p>bad &lt;b&gt;</p>");
  searchIds = ["feed:1", "feed:2"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:1", "feed:2"]);
  searchIds = ["feed:2", "feed:1"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:2", "feed:1"]);
  expect((await (await api("/api/bookmarks?q=x&limit=1&offset=1")).json()).map((b: any) => b.id)).toEqual(["feed:1"]);
});

test("events stream store changes", async () => {
  const controller = new AbortController();
  const res = await api("/api/events", { signal: controller.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  store.saveAccount({ id: "evt", plugin: "srv", status: "idle" });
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

test("deleting an account removes everything", async () => {
  store.saveAccount({ id: "gone", plugin: "srv", status: "idle" });
  store.saveBookmark(bookmark("gone", "srv", 1, "a"));
  expect((await api("/api/accounts/gone", { method: "DELETE" })).status).toBe(200);
  expect(index.remove).toHaveBeenCalledWith("gone:1");
  expect(media.delete).toHaveBeenCalledWith("gone");
  expect(access.deleteProfile).toHaveBeenCalledWith("gone");
  expect(store.account("gone")).toBeUndefined();
  expect((await api("/api/accounts/gone", { method: "DELETE" })).status).toBe(404);
});

test("MCP tools over HTTP", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const text = (r: any) => JSON.parse(r.content[0].text);

  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(
    ["capture", "inspect_account", "list_accounts", "read_plugin", "resume_account", "search_bookmarks", "test_sync", "write_plugin"],
  );

  const source = plugin("srvnew", "return html`new`;");
  expect((await client.callTool({ name: "write_plugin", arguments: { id: "srvnew", source } })).isError).toBeFalsy();
  expect(text(await client.callTool({ name: "read_plugin", arguments: { id: "srvnew" } })).source).toBe(source);
  expect((await client.callTool({ name: "write_plugin", arguments: { id: "../x", source } })).isError).toBe(true);

  expect(text(await client.callTool({ name: "test_sync", arguments: { accountId: "feed" } }))).toEqual({ items: [], log: ["fake test"] });
  const inspected = text(await client.callTool({ name: "inspect_account", arguments: { accountId: "feed" } }));
  expect(inspected.pluginSource).toContain('id: "srv"');
  expect(inspected.log).toEqual(["line 1"]);
  await client.close();
});
