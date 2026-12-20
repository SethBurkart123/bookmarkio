import { afterAll, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keyed } from "./mcp";
import { NeedsAuth, type Access, type AppEvent, type Bookmark, type Facets, type Item, type RenderedBookmark, type Sync } from "../src/contracts";
import { ADDED, claimWait, merge, moveLinks, reclaimWebLinks } from "../src/links";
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
  match: (url) => url.pathname === "/watch" ? (url.searchParams.get("v") ?? undefined) : undefined,
  read: async (url, ctx) => ({ externalId: url.searchParams.get("v")!, url: url.href, title: (await ctx.page()).title, text: "" }),
  render: (b) => html\`<p class="tube">\${b.title}</p>\` };`,
);
// A platform plugin that reads /post links through the signed-in page, like X: the test's stub page answers.
await Bun.write(
  join(paths.plugins, "post.ts"),
  `import { html } from "${contracts}";
export default { id: "post", name: "Post",
  match: (url) => url.pathname.startsWith("/post/") ? url.pathname.slice(6) : undefined,
  read: async (url, ctx) => ({ externalId: url.pathname.slice(6), url: url.href, title: (await ctx.page()).title, text: "public" }),
  fetch: async (ctx, url, opts) => ctx.page.read(url.pathname.slice(6), opts),
  render: (b) => html\`<p class="post">\${b.text}</p>\` };`,
);
// Two platform plugins that both claim /clip links, counting how often they are asked.
const claimCalls: Record<string, number> = ((globalThis as any).claimCalls = {});
for (const id of ["clip", "reel"])
  await Bun.write(
    join(paths.plugins, `${id}.ts`),
    `export default { id: "${id}", name: "${id}", loginUrl: "https://${id}.test/login",
  match(url) {
    globalThis.claimCalls["${id}"] = (globalThis.claimCalls["${id}"] ?? 0) + 1;
    return url.pathname === "/clip" ? "c" : undefined;
  },
  read: async (url) => ({ externalId: "c", url: url.href, text: "" }),
  render: () => "" };`,
  );
// Plugins that probe /async from an API, and throw on or never answer /hang.
await Bun.write(
  join(paths.plugins, "api.ts"),
  `export default { id: "api", name: "Api", render: () => "",
  probe: async (url) => url.pathname === "/async" ? { externalId: "a", url: url.href, text: "" } : undefined };`,
);
await Bun.write(join(paths.plugins, "broken.ts"), `export default { id: "broken", name: "Broken", render: () => "", probe(url) { if (url.pathname === "/hang") throw new Error("boom"); } };`);
await Bun.write(join(paths.plugins, "stuck.ts"), `export default { id: "stuck", name: "Stuck", render: () => "", probe: (url) => url.pathname === "/hang" ? new Promise(() => {}) : undefined };`);

const PNG = new Uint8Array(100).fill(7);
const MB = 1024 * 1024;
let hugeSent = 0;
const page = (head: string) => new Response(`<!doctype html><html><head>${head}</head><body><p>body</p></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
const requested: string[] = [];
let archivedStory: string | undefined;
const site = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    requested.push(path);
    if (path === "/story" && archivedStory) return new Response(archivedStory, { headers: { "content-type": "text/html" } });
    if (path.startsWith("/post/")) return page('<meta property="og:title" content="Public post">');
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

// The stub page of the post plugin: read(id) answers from posts, or throws what is there.
const posts: Record<string, Item | Error | undefined> = {};
const read = mock(async (id: string, _opts?: { replies?: boolean }) => {
  const answer = posts[id];
  if (answer instanceof Error) throw answer;
  return answer;
});
const withPage = mock(async (_profile: string, fn: (page: unknown) => Promise<unknown>) => fn({ read }));
const access = { signIn: mock(async () => {}), withPage, capture: mock(), deleteProfile: mock(async () => {}) } as unknown as Access;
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
    collections: ["Added"],
    tags: [],
  });
  expect(b.view.blocks.some((blk) => blk.kind === "title" && blk.text === "Fixture & Article")).toBe(true);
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
  expect(JSON.stringify(detail.view)).toContain(at("/article"));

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
  expect(body).toMatchObject({ id: "tube-acc:abc", plugin: "tube", collections: ["Liked", "Added"], tags: ["music", "new"] });
  expect((await json(await post("/api/bookmarks/preview", { url: at("/watch?v=xyz") }))).body).toMatchObject({ id: "tube-acc:xyz", title: "Tube video", view: { blocks: [{ kind: "custom", html: '<p class="tube">Tube video</p>' }] } });
  store.deleteAccount("tube-acc");
}, 60_000);

test("a link several plugins claim goes to the first unless the caller picks another claimant", async () => {
  const { body } = await json(await post("/api/bookmarks/preview", { url: at("/clip") }));
  const claims = body.claims.map((c: { id: string }) => c.id);
  expect(claims.toSorted()).toEqual(["clip", "reel"]);
  expect(body.plugin).toBe(claims[0]);
  expect((await json(await post("/api/bookmarks/preview", { url: at("/clip"), plugin: claims[1] }))).body.plugin).toBe(claims[1]);
  expect((await json(await post("/api/bookmarks", { url: at("/clip"), plugin: claims[1] }))).body).toMatchObject({ id: `${claims[1]}:c`, plugin: claims[1] });
  expect(await json(await post("/api/bookmarks", { url: at("/clip"), plugin: "tube" }))).toEqual({ status: 400, body: { error: "tube does not take this link" } });
  for (const id in claimCalls) delete claimCalls[id];
  await post("/api/bookmarks", { url: at("/clip") });
  expect(claimCalls).toEqual({ clip: 1, reel: 1 }); // one claim per plugin per link
  expect((await json(await post("/api/bookmarks/preview", { url: at("/watch?v=xyz") }))).body.claims).toBeUndefined();
});

test("an async claimer takes its link; one that throws or never answers is passed over for web", async () => {
  expect((await json(await post("/api/bookmarks/preview", { url: at("/async") }))).body).toMatchObject({ id: "api:a", plugin: "api" });
  claimWait.ms = 50;
  const { body } = await json(await post("/api/bookmarks/preview", { url: at("/hang") }));
  claimWait.ms = 10_000;
  expect(body).toMatchObject({ plugin: "web" });
  expect(body.claims).toBeUndefined();
});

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
  expect(plugins).toContainEqual(expect.objectContaining({ id: "web", name: "Links", canFetch: false }));
  expect(await json(await post("/api/accounts", { plugin: "web" }))).toEqual({ status: 400, body: { error: "No local data available for web" } });
  expect(store.accounts().some((a) => a.plugin === "web")).toBe(false);
  const facets: Facets = await (await fetch(server.url + "/api/facets")).json();
  expect(facets.plugins.find((p) => p.id === "web")).toMatchObject({ name: "Links", collections: [{ name: "Added", count: 2 }] });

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

test("MCP add_bookmark and inspect", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url));
  const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<any>;
  const added = JSON.parse((await call("add_bookmark", { url: at("/bare"), tags: ["agent"] })).content[0].text);
  expect(added).toMatchObject({ id: `web:${at("/bare")}`, tags: ["agent"] });
  expect((await call("add_bookmark", { url: "ftp://x" })).isError).toBe(true);
  const inspected = JSON.parse((await call("inspect")).content[0].text);
  expect(inspected.plugins.find((p: any) => p.id === "web")).toEqual({ id: "web", name: "Links", file: join(paths.plugins, "web.ts"), loads: true });
  await client.close();
}, 60_000);

const postAccount = () => store.saveAccount({ id: "post-acc", plugin: "post", profile: "pp", status: "idle", enabled: true });
const synced = (n: string, extra: Partial<Bookmark> = {}): Bookmark => ({
  id: `post-acc:${n}`, accountId: "post-acc", plugin: "post", externalId: n, url: at(`/post/${n}`), text: "old", savedAt: "2026-01-01T00:00:00.000Z",
  attachments: [], meta: {}, collections: ["Likes"], tags: ["keep"], ...extra,
});
const refresh = (id: string, body: unknown = {}) => post(`/api/bookmarks/${encodeURIComponent(id)}/refresh`, body);

test("a pasted link a plugin can fetch is read through its account, never from the public page, and merges with the synced copy", async () => {
  postAccount();
  store.saveBookmark(synced("1"));
  posts["1"] = { externalId: "1", url: at("/post/1"), text: "the whole thread", meta: { thread: ["second"] } };
  posts["2"] = { externalId: "2", url: at("/post/2"), text: "a fresh post" };
  requested.length = 0;

  const preview = (await json(await post("/api/bookmarks/preview", { url: at("/post/2") }))).body;
  expect(preview).toMatchObject({ id: "post-acc:2", accountId: "post-acc", plugin: "post", text: "a fresh post", collections: ["Added"], view: { blocks: [{ kind: "custom", html: '<p class="post">a fresh post</p>' }] } });
  expect(store.has("post-acc:2")).toBe(false);

  await post("/api/bookmarks/preview", { url: at("/post/1") });
  const reads = withPage.mock.calls.length;
  const { body } = await json(await post("/api/bookmarks", { url: at("/post/1"), tags: ["new"] }));
  expect(body).toMatchObject({ id: "post-acc:1", text: "the whole thread", meta: { thread: ["second"] }, collections: ["Likes", "Added"], tags: ["keep", "new"], savedAt: "2026-01-01T00:00:00.000Z" });
  expect(withPage).toHaveBeenLastCalledWith("pp", expect.any(Function), { separateTab: true, captureOnError: "post-acc" });
  expect(withPage.mock.calls.length).toBe(reads); // the save took the preview's read
  expect(requested.filter((p) => p.startsWith("/post/"))).toEqual([]);
}, 60_000);

test("a quick preview and a save without a full preview never wait on the signed-in read; the save completes in the background", async () => {
  postAccount();
  posts["5"] = { externalId: "5", url: at("/post/5"), text: "read in full" };
  const reads = withPage.mock.calls.length;
  expect((await json(await post("/api/bookmarks/preview", { url: at("/post/5"), quick: true }))).body).toMatchObject({ id: "post-acc:5", text: "public" });
  expect(withPage.mock.calls.length).toBe(reads);

  // The signed-in read is held until the save has answered, so a save that waited on it would never return.
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  withPage.mockImplementationOnce(async (_profile, fn) => (await held, fn({ read })));
  expect((await json(await post("/api/bookmarks", { url: at("/post/5") }))).body).toMatchObject({ id: "post-acc:5", text: "public" });
  release();
  for (let i = 0; i < 200 && store.bookmark("post-acc:5")?.text !== "read in full"; i++) await Bun.sleep(10);
  expect(store.bookmark("post-acc:5")).toMatchObject({ text: "read in full", collections: ["Added"] });
}, 60_000);

test("without a usable account a pasted link falls back to the public page, still under its plugin", async () => {
  store.deleteAccount("post-acc");
  expect((await json(await post("/api/bookmarks/preview", { url: at("/post/3") }))).body).toMatchObject({ id: "post:3", title: "Public post", text: "public", collections: ["Added"] });

  postAccount();
  posts["3"] = new NeedsAuth();
  expect((await json(await post("/api/bookmarks/preview", { url: at("/post/3") }))).body).toMatchObject({ id: "post-acc:3", text: "public" });
  expect(store.account("post-acc")?.status).toBe("needs_auth");
  expect(requested).toContain("/post/3");
}, 60_000);

test("refresh merges the fresh read, clears partial, and keeps tags, note, collections, savedAt and saved media", async () => {
  postAccount();
  const image = { type: "image" as const, url: at("/img.png"), path: "post-acc/kept.png", bytes: 100 };
  store.saveBookmark(synced("4", { note: "mine", attachments: [image], partial: true }));
  posts["4"] = { externalId: "4", url: at("/post/4"), title: "Thread", text: "zebra walrus thread", attachments: [{ type: "image", url: at("/img.png") }], savedAt: "2030-01-01T00:00:00.000Z" };
  const events: AppEvent[] = [];
  const unsubscribe = subscribe((e) => events.push(e));
  const { status, body } = await json(await refresh("post-acc:4", { replies: true }));
  unsubscribe();
  expect(read).toHaveBeenLastCalledWith("4", { replies: true });
  expect((await refresh("post-acc:4", { replies: "yes" })).status).toBe(400);

  expect(status).toBe(200);
  expect(body).toMatchObject({ id: "post-acc:4", title: "Thread", text: "zebra walrus thread", note: "mine", tags: ["keep"], collections: ["Likes"], savedAt: "2026-01-01T00:00:00.000Z", attachments: [image] });
  expect(body.view).toEqual({ blocks: [{ kind: "custom", html: '<p class="post">zebra walrus thread</p>' }] });
  expect(store.bookmark("post-acc:4")).toMatchObject({ text: "zebra walrus thread", attachments: [image] });
  expect(store.bookmark("post-acc:4")?.partial).toBeUndefined();
  expect(events).toContainEqual({ type: "bookmark", id: "post-acc:4", accountId: "post-acc" });
  const found = (await (await fetch(server.url + "/api/bookmarks?q=zebra%20walrus")).json()) as Bookmark[];
  expect(found.map((b) => b.id)).toContain("post-acc:4");
}, 60_000);

test("a refresh keeps every saved file: matched by URL path across rotated hosts and queries, kept when left out", async () => {
  const saved = (url: string, path: string) => ({ type: "image" as const, url, path });
  const stored = { ...synced("m"), attachments: [saved("https://a.cdn/x.jpg?sig=1", "m/x.jpg"), saved("https://a.cdn/gone.jpg", "m/gone.jpg"), { type: "image" as const, url: "https://a.cdn/unsaved.jpg" }] };
  const fresh = [{ type: "image" as const, url: "https://b.cdn/new.jpg" }, { type: "image" as const, url: "https://b.cdn/x.jpg?sig=2" }];
  expect(merge(stored, { ...stored, attachments: fresh }).attachments).toEqual([fresh[0]!, saved("https://b.cdn/x.jpg?sig=2", "m/x.jpg"), saved("https://a.cdn/gone.jpg", "m/gone.jpg")]);
  expect(merge(stored, { ...stored, attachments: [] }).attachments).toEqual([saved("https://a.cdn/x.jpg?sig=1", "m/x.jpg"), saved("https://a.cdn/gone.jpg", "m/gone.jpg")]);
});

test("links from before the Added rename move once; a real collection called Links stays", () => {
  store.setSetting("linksMoved", false);
  store.saveAccount({ id: "mv-tube", plugin: "tube", profile: "mv", status: "idle", enabled: true, feeds: [{ id: "pl", name: "Links" }] });
  const row = (id: string, plugin: string, accountId: string, collections: string[]) =>
    store.saveBookmark({ id, plugin, accountId, externalId: id, url: "u", text: "", savedAt: "2026", attachments: [], meta: {}, collections, tags: [] });
  row("mv:web", "web", "web", ["Links", ADDED]);
  row("mv:pasted", "post", "mv-post", ["Links"]);
  row("mv:playlist", "tube", "mv-tube", ["Links"]);
  row("mv:both", "post", "mv-post", ["Links", "Likes"]);
  moveLinks();
  row("mv:later", "web", "web", ["Links"]);
  moveLinks();
  const collections = (id: string) => store.bookmark(id)?.collections;
  expect(["mv:web", "mv:pasted", "mv:playlist", "mv:both", "mv:later"].map(collections)).toEqual([[ADDED], [ADDED], ["Links"], ["Links", "Likes"], ["Links"]]);
});

test("a web archive survives its source vanishing after a refresh", async () => {
  const story = (revision: string) => `<html><head><meta name="author" content="Ada"></head><body><nav>Menu</nav>
    <article><h2>Harbor survey</h2><p>${revision}</p><img src="/img.png" alt="Tide chart"><video><source src="/tide.mp4"></video></article></body></html>`;
  archivedStory = story("The first reading.");
  const { id, article } = await (await post("/api/bookmarks", { url: at("/story") })).json();
  expect(article).toMatchObject({ byline: "Ada", readingMinutes: 1 });
  expect(article.markdown).toContain("The first reading.");
  archivedStory = story("The corrected reading.");
  const updated = await (await refresh(id)).json();
  expect(updated.article.markdown).toContain("## Harbor survey");
  expect(updated.article.markdown).toContain("The corrected reading.");
  expect(updated.article.markdown).not.toContain("Menu");
  expect(updated.article.markdown).toContain(`![Tide chart](${at("/img.png")})`);
  expect(updated.article.markdown).toContain(`[Watch video](${at("/tide.mp4")})`);
  expect(updated.attachments).toContainEqual({ type: "video", url: at("/tide.mp4") });
  archivedStory = undefined;
  expect((await refresh(id)).ok).toBe(false);
  expect(store.bookmark(id)?.article).toEqual(updated.article);
  for (let attempt = 0; attempt < 50 && !store.bookmark(id)?.attachments[0]?.path; attempt++) await Bun.sleep(20);
  const image = store.bookmark(id)!.attachments[0]!;
  expect(image.url).toBe(at("/img.png"));
  expect(new Uint8Array(await (await fetch(`${server.url}/media/${image.path}`)).arrayBuffer())).toEqual(PNG);
});

test("refresh refuses a signed-out account (409) and a vanished post (404)", async () => {

  postAccount();
  store.saveBookmark(synced("5"));
  posts["5"] = new NeedsAuth();
  expect(await json(await refresh("post-acc:5"))).toEqual({ status: 409, body: { error: "Post is signed out" } });
  expect(store.account("post-acc")?.status).toBe("needs_auth");

  postAccount();
  posts["5"] = undefined;
  expect(await json(await refresh("post-acc:5"))).toEqual({ status: 404, body: { error: "This post is no longer available" } });
  expect(store.bookmark("post-acc:5")).toEqual(synced("5"));
});

test("MCP refresh_bookmark", async () => {
  postAccount();
  store.saveBookmark(synced("6"));
  posts["6"] = { externalId: "6", url: at("/post/6"), text: "read by an agent" };
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url));
  const call = async (args: Record<string, unknown>) => client.callTool({ name: "refresh_bookmark", arguments: args }) as Promise<any>;
  expect(JSON.parse((await call({ id: "post-acc:6", replies: true })).content[0].text)).toMatchObject({ id: "post-acc:6", text: "read by an agent", collections: ["Likes"] });
  expect(read).toHaveBeenLastCalledWith("6", { replies: true });
  expect(JSON.parse((await call({ id: `web:${at("/article")}` })).content[0].text).title).toBe("Fixture & Article");
  await client.close();
}, 60_000);

test("the extension saves a bookmark and appends a selected passage once", async () => {
  const origin = "chrome-extension://dihoimbggeggklbfncdidllenhhdlkhj";
  const request = (path: string, body?: unknown, from = origin) => fetch(server.url + path, {
    method: body === undefined ? "GET" : "POST", headers: { Origin: from, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const input = { url: at("/bare?extension=1"), collections: ["Reading"] };
  expect((await request("/api/bookmarks", input, "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status).toBe(403);
  const saved = (await json(await request("/api/bookmarks", { ...input, note: "My original note" }))).body;
  expect(saved.collections).toEqual([ADDED, "Reading"]);
  expect((await json(await request("/api/bookmarks", input))).body.id).toBe(saved.id);
  const path = "/api/bookmarks/" + encodeURIComponent(saved.id);
  const passage = { text: "A selected passage", destination: { kind: "bookmark" } };
  for (let i = 0; i < 2; i++) {
    const clipped = await request(path + "/clips", passage);
    expect(clipped.status, await clipped.text()).toBe(200);
  }
  const matches = (await json(await request("/api/bookmarks?url=" + encodeURIComponent(input.url)))).body;
  expect(matches).toHaveLength(1);
  const [bookmark] = matches;
  expect(bookmark.note).toStartWith("My original note\n\n> A selected passage");
  expect(bookmark.note.match(/A selected passage/g)).toHaveLength(1);
  expect((await request(path + "/clips", { ...passage, destination: { kind: "page", id: "private" } })).status).toBe(403);
  expect((await request("/api/bookmarks/bulk", { ids: [saved.id], delete: true })).status).toBe(403);
  expect((await request("/mcp")).status).toBe(403);
  expect((await request("/api/accounts")).status).toBe(403);
});

test("reclaimWebLinks migrates previously-web bookmarks to newly matching plugins while keeping tags, notes, and memberships", async () => {
  const url = at("/watch?v=reclaim1");
  const oldId = `web:${url}`;
  store.saveBookmark({
    id: oldId, accountId: "web", plugin: "web", externalId: url, url, title: "Old Tube", text: "",
    savedAt: "2026-01-01T00:00:00.000Z", attachments: [], meta: {}, collections: [ADDED], tags: ["video"], note: "watch later",
  });
  expect(await reclaimWebLinks()).toBeGreaterThanOrEqual(1);
  expect(store.bookmark(oldId)).toBeUndefined();
  const moved = store.bookmarks({ plugin: "tube" }).find((b) => b.externalId === "reclaim1");
  expect(moved).toMatchObject({ plugin: "tube", externalId: "reclaim1", tags: ["video"], note: "watch later", collections: [ADDED] });
  expect(store.memberships(moved!.id).some((m) => m.plugin === "tube" && m.collection === ADDED)).toBe(true);
});

test("a browser pairs automatically from the pinned extension, by code from anywhere else, and its token opens only the extension's routes", async () => {
  const call = (path: string, init: { method?: string; origin?: string; token?: string; body?: unknown } = {}) => fetch(server.url + path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { ...(init.origin && { Origin: init.origin }), ...(init.token && { Authorization: `Bearer ${init.token}` }), "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const firefox = "moz-extension://4a1f9c2e-0000-4000-8000-000000000000";
  const auto = await json(await call("/api/capture/pair", { origin: "chrome-extension://dihoimbggeggklbfncdidllenhhdlkhj", body: { name: "Chrome" } }));
  expect(auto.status).toBe(200);
  expect(auto.body.token).toStartWith("bmc_");

  expect((await call("/api/capture/pair", { origin: firefox, body: { name: "Firefox" } })).status).toBe(403);
  expect((await call("/api/capture/pair", { origin: firefox, body: { name: "Firefox", code: "000000" } })).status).toBe(403);
  // A web page can't spend a code's guesses.
  expect((await call("/api/capture/pair", { origin: "https://evil.example", body: { name: "Page", code: "000000" } })).status).toBe(403);
  const { code } = (await json(await call("/api/capture/code", { body: {} }))).body;
  const paired = await json(await call("/api/capture/pair", { origin: firefox, body: { name: "Firefox", code } }));
  expect(paired.status).toBe(200);
  const token = paired.body.token as string;
  // The code works once.
  expect((await call("/api/capture/pair", { origin: firefox, body: { name: "Again", code } })).status).toBe(403);

  expect((await call("/api/capture/scripts", { origin: firefox })).status).toBe(403);
  expect((await call("/api/capture/scripts", { origin: firefox, token })).status).toBe(200);
  expect((await call("/api/facets", { origin: firefox, token })).status).toBe(200);
  expect((await call("/api/accounts", { origin: firefox, token })).status).toBe(403);
  expect((await call("/mcp", { origin: firefox, token, body: {} })).status).toBe(403);

  const listed = (await json(await call("/api/capture/browsers"))).body as { id: string; name: string }[];
  expect(listed.map((b) => b.name)).toEqual(expect.arrayContaining(["Chrome", "Firefox"]));
  await call(`/api/capture/browsers/${listed.find((b) => b.name === "Firefox")!.id}`, { method: "DELETE" });
  expect((await call("/api/capture/scripts", { origin: firefox, token })).status).toBe(403);
});

test("the listener for other computers turns off with null, keeps a working address when a new one can't bind, and says 401 to a revoked token", async () => {
  const put = (listen: string | null) => fetch(server.url + "/api/capture/listen", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listen }) });
  const free = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = free.port;
  free.stop(true);
  const appHost = new URL(server.url).host.replace("localhost", "127.0.0.1");
  // Set only by the environment: a failed change leaves the setting unset, so the environment's address still applies.
  process.env.BOOKMARKIO_CAPTURE_LISTEN = `127.0.0.1:${port}`;
  try {
    expect((await put(appHost)).status).toBe(400);
    expect((await json(await fetch(server.url + "/api/capture/listen"))).body.listen).toBe(`127.0.0.1:${port}`);
  } finally {
    delete process.env.BOOKMARKIO_CAPTURE_LISTEN;
  }
  expect((await put(`127.0.0.1:${port}`)).status).toBe(200);
  // The app's own port is taken, so this one can't bind and the working listener stays.
  const taken = await put(appHost);
  expect(taken.status).toBe(400);
  expect((await json(await fetch(server.url + "/api/capture/listen"))).body.listen).toBe(`127.0.0.1:${port}`);

  const revoked = await fetch(`http://127.0.0.1:${port}/api/capture/scripts`, { headers: { Authorization: "Bearer bmc_revokedrevokedrevoked00" } });
  expect(revoked.status).toBe(401);
  expect((await fetch(`http://127.0.0.1:${port}/api/accounts`)).status).toBe(404);

  process.env.BOOKMARKIO_CAPTURE_LISTEN = `127.0.0.1:${port}`;
  try {
    expect((await json(await put(null))).body.listen).toBeNull();
  } finally {
    delete process.env.BOOKMARKIO_CAPTURE_LISTEN;
  }
});
