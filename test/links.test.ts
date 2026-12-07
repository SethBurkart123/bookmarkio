import { afterAll, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Access, AppEvent, Bookmark, Facets, RenderedBookmark, Sync } from "../src/contracts";
import { createMedia } from "../src/media";
import { paths } from "../src/paths";
import { createSearchIndex } from "../src/search";
import { serve } from "../src/server";
import { store, subscribe } from "../src/store";
import { createSync } from "../src/sync";

const contracts = join(import.meta.dir, "../src/contracts.ts");
await Bun.write(join(paths.plugins, "web.ts"), `export { default } from "${join(import.meta.dir, "../plugins/web.ts")}";`);
// A platform plugin that owns /watch links, like YouTube.
await Bun.write(
  join(paths.plugins, "tube.ts"),
  `import { html } from "${contracts}";
export default { id: "tube", name: "Tube", loginUrl: "https://tube.test/login", feeds: () => [], async *sync() {},
  fromUrl: (url, page) => url.pathname === "/watch" ? { externalId: url.searchParams.get("v"), url: url.href, title: page.title, text: "" } : undefined,
  render: (b) => html\`<p class="tube">\${b.title}</p>\` };`,
);

const PNG = new Uint8Array(100).fill(7);
const MB = 1024 * 1024;
let hugeSent = 0;
const page = (head: string) => new Response(`<!doctype html><html><head>${head}</head><body><p>body</p></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
const site = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/article")
      return page(`<title>Ignored title</title>
        <meta property="og:title" content="Fixture &amp; Article">
        <meta property="og:description" content="A page about &quot;fixtures&quot;.">
        <meta property="og:image" content="/img.png?a=1&amp;b=2">
        <meta property="og:site_name" content="Fixture Times">
        <meta name="author" content="Ada">
        <meta property="article:published_time" content="2026-03-04T05:06:07Z">
        <link rel="shortcut icon" href="/icon.png">`);
    if (path === "/bare") return page("<title>Bare &amp; plain</title>");
    if (path === "/nothing") return page("");
    if (path === "/watch") return page('<meta property="og:title" content="Tube video">');
    if (path === "/img.png") return new Response(PNG, { headers: { "content-type": "image/png" } });
    if (path === "/huge")
      return new Response(
        new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode('<html><head><meta property="og:title" content="Huge">')),
          pull(c) {
            if (hugeSent >= 100 * MB) return c.close();
            hugeSent += 64 * 1024;
            c.enqueue(new Uint8Array(64 * 1024).fill(32));
          },
        }),
        { headers: { "content-type": "text/html" } },
      );
    return new Response("nope", { status: 404 });
  },
});

const access = { signIn: mock(async () => {}), withPage: mock(), capture: mock(), deleteProfile: mock(async () => {}) } as unknown as Access;
const media = createMedia();
const index = createSearchIndex();
const sync = { start: mock(), run: mock(async () => {}), test: mock(), log: mock(() => []) } as unknown as Sync;
const server = serve({ access, media, index, sync }, 0);
afterAll(() => {
  server.stop();
  site.stop(true);
});

const post = (path: string, body: unknown) => fetch(server.url + path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const json = async (res: Response) => ({ status: res.status, body: await res.json() });
const at = (path: string) => site.url.origin + path;

test("preview renders what a link would be saved as and stores nothing", async () => {
  const { status, body } = await json(await post("/api/bookmarks/preview", { url: at("/article?utm_source=x#top") }));
  expect(status).toBe(200);
  const b = body as RenderedBookmark;
  expect(b).toMatchObject({
    id: `web:${at("/article")}`,
    accountId: "web",
    plugin: "web",
    externalId: at("/article"),
    title: "Fixture & Article",
    text: 'A page about "fixtures".',
    author: "Ada",
    createdAt: "2026-03-04T05:06:07.000Z",
    attachments: [{ type: "image", url: at("/img.png?a=1&b=2") }],
    meta: { siteName: "Fixture Times", favicon: at("/icon.png") },
    collections: ["Links"],
    tags: [],
  });
  expect(b.html).toContain('class="web-detail"');
  expect(b.html).toContain("Fixture &amp; Article");
  expect(store.has(b.id)).toBe(false);
});

test("saving stores, announces, indexes and saves the preview image; the same link again merges tags", async () => {
  const events: AppEvent[] = [];
  const unsubscribe = subscribe((e) => events.push(e));
  const first = (await json(await post("/api/bookmarks", { url: at("/article?utm_source=news&fbclid=1#comments"), tags: ["read later"], note: "for friday" }))).body as Bookmark;
  unsubscribe();
  const id = `web:${at("/article")}`;
  expect(first).toMatchObject({ id, tags: ["read later"], note: "for friday" });
  expect(events).toContainEqual({ type: "bookmark", id, accountId: "web" });

  const second = (await json(await post("/api/bookmarks", { url: at("/article"), tags: ["read later", "ai"] }))).body as Bookmark;
  expect(second).toMatchObject({ id, tags: ["read later", "ai"], note: "for friday" });
  expect(store.bookmarks({ plugin: "web" }).filter((b) => b.url === at("/article"))).toHaveLength(1);

  const found = (await (await fetch(server.url + "/api/bookmarks?q=fixture%20article")).json()) as Bookmark[];
  expect(found.map((b) => b.id)).toContain(id);
  const detail = await (await fetch(`${server.url}/api/bookmarks/${encodeURIComponent(id)}`)).json();
  expect(detail.html).toContain(at("/article"));

  let saved: Bookmark | undefined;
  for (let i = 0; i < 100 && !saved?.attachments[0]?.path; i++, await Bun.sleep(20)) saved = store.bookmark(id);
  expect(saved!.attachments[0]!.path).toStartWith("web/");
  expect(existsSync(join(paths.media, saved!.attachments[0]!.path!))).toBe(true);
}, 60_000);

test("pages without metadata fall back to their title or hostname", async () => {
  expect((await json(await post("/api/bookmarks", { url: at("/bare") }))).body).toMatchObject({ title: "Bare & plain", text: "", attachments: [] });
  expect((await json(await post("/api/bookmarks/preview", { url: at("/nothing") }))).body).toMatchObject({ title: site.url.hostname, meta: { siteName: site.url.hostname } });
}, 60_000);

test("a plugin that owns the link takes it, under its account, merging with the synced copy", async () => {
  store.saveAccount({ id: "tube-acc", plugin: "tube", profile: "tube", status: "idle", enabled: true });
  store.saveBookmark({ id: "tube-acc:abc", accountId: "tube-acc", plugin: "tube", externalId: "abc", url: "https://tube.test/watch?v=abc", text: "", savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: ["Liked"], tags: ["music"] });
  const { body } = await json(await post("/api/bookmarks", { url: at("/watch?v=abc"), tags: ["new"] }));
  expect(body).toMatchObject({ id: "tube-acc:abc", plugin: "tube", collections: ["Liked"], tags: ["music", "new"] });
  expect((await json(await post("/api/bookmarks/preview", { url: at("/watch?v=xyz") }))).body).toMatchObject({ id: "tube-acc:xyz", title: "Tube video", html: '<p class="tube">Tube video</p>' });
  store.deleteAccount("tube-acc");
}, 60_000);

test("bad and unreachable links are 400s with a reason", async () => {
  for (const url of ["ftp://example.com/x", "not a link", "javascript:alert(1)"])
    expect(await json(await post("/api/bookmarks", { url }))).toEqual({ status: 400, body: { error: `Not an http(s) link: ${url}` } });
  const unreachable = await json(await post("/api/bookmarks/preview", { url: "http://127.0.0.1:1/" }));
  expect(unreachable.status).toBe(400);
  expect(unreachable.body.error).toStartWith("Could not reach 127.0.0.1");
  expect((await post("/api/bookmarks", {})).status).toBe(400);
});

test("a 100 MB page is read only up to the cap", async () => {
  expect((await json(await post("/api/bookmarks/preview", { url: at("/huge") }))).body).toMatchObject({ title: "Huge" });
  await Bun.sleep(50);
  expect(hugeSent).toBeLessThan(20 * MB); // the 2 MB cap plus what socket buffers let the server send ahead
});

test("web needs no account: plugins, connect, accounts, facets and sync", async () => {
  const plugins = await (await fetch(server.url + "/api/plugins")).json();
  expect(plugins).toContainEqual({ id: "web", name: "Links" });
  expect(await json(await post("/api/accounts", { plugin: "web" }))).toEqual({ status: 400, body: { error: "Cannot connect web: web has nothing to sign in to" } });
  expect(store.accounts().some((a) => a.plugin === "web")).toBe(false);
  const facets: Facets = await (await fetch(server.url + "/api/facets")).json();
  expect(facets.plugins.find((p) => p.id === "web")).toMatchObject({ name: "Links", collections: [{ name: "Links", count: 2 }] });

  // An account made by hand for web fails its sync with a reason instead of crashing the runner.
  store.saveAccount({ id: "web-hand", plugin: "web", profile: "web-hand", status: "idle", enabled: true });
  await createSync({ access, media, index }).run("web-hand");
  expect(store.account("web-hand")?.lastError).toStartWith("Links has nothing to sync");
  store.deleteAccount("web-hand");
});

test("tag colours and icons are set and cleared independently, and shown in facets", async () => {
  const put = (name: string, body: unknown) => fetch(`${server.url}/api/tags/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const tag = async (name: string) => ((await (await fetch(server.url + "/api/facets")).json()) as Facets).tags.find((t) => t.name === name);
  expect((await put("read later", { color: "teal" })).status).toBe(200);
  expect(await tag("read later")).toEqual({ name: "read later", count: 1, color: "teal" });
  expect((await put("read later", { icon: "book-open" })).status).toBe(200);
  expect(await tag("read later")).toEqual({ name: "read later", count: 1, color: "teal", icon: "book-open" });
  expect((await put("read later", { color: null })).status).toBe(200);
  expect(await tag("read later")).toEqual({ name: "read later", count: 1, icon: "book-open" });
  expect((await put("read later", { icon: null, color: "blue" })).status).toBe(200);
  expect(await tag("read later")).toEqual({ name: "read later", count: 1, color: "blue" });
  expect((await put("unused yet", { color: "pink" })).status).toBe(200);
  expect((await put("read later", { color: "magenta" })).status).toBe(400);
  for (const icon of ["Book", "../x", "", "a".repeat(41), 7]) expect((await put("read later", { icon })).status).toBe(400);
  expect((await put("read later", { color: "red", icon: "Star" })).status).toBe(400);
  expect(await tag("read later")).toEqual({ name: "read later", count: 1, color: "blue" }); // a rejected PUT changes nothing
});

test("MCP add_bookmark and list_plugins", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<any>;
  const added = JSON.parse((await call("add_bookmark", { url: at("/bare"), tags: ["agent"] })).content[0].text);
  expect(added).toMatchObject({ id: `web:${at("/bare")}`, tags: ["agent"] });
  expect((await call("add_bookmark", { url: "ftp://x" })).isError).toBe(true);
  const listed = JSON.parse((await call("list_plugins")).content[0].text);
  expect(listed.find((p: any) => p.id === "web")).toEqual({ id: "web", name: "Links", file: join(paths.plugins, "web.ts"), loads: true });
  await client.close();
}, 60_000);
