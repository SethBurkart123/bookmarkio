import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keyed } from "./mcp";
import { accountName, DEFAULT_MEDIA_POLICY, type Access, type Account, type Bookmark, type Capture, type Facets, type Media, type SearchIndex, type Sync } from "../src/contracts";
import { paths } from "../src/paths";
import { createSearchIndex } from "../src/search";
import { serve } from "../src/server";
import { store } from "../src/store";

const contracts = join(import.meta.dir, "../src/contracts.ts");
const plugin = (id: string, render: string) => `import { html } from "${contracts}";
export default { id: "${id}", name: "${id.toUpperCase()}", loginUrl: "https://${id}.test/login", feeds: () => [], async *sync() {}, render(b, view) { ${render} } };`;
await Bun.write(join(paths.plugins, "youtube.ts"), `export { default } from "${join(import.meta.dir, "../plugins/youtube.ts")}";`);
await Bun.write(join(paths.plugins, "srv.ts"), plugin("srv", "return html`<p class=${view}>${b.text}</p>`;"));
await Bun.write(join(paths.plugins, "srvbad.ts"), plugin("srvbad", 'throw new Error("boom");'));
const fields = [
  { key: "model", label: "Model", type: "select", default: "small", options: [{ value: "small", label: "Small" }, { value: "large", label: "Large" }], reindex: true },
  { key: "boost", label: "Boost", type: "select", default: "on", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] },
];
await Bun.write(join(paths.plugins, "srvset.ts"), `export default { id: "srvset", name: "Set", settings: ${JSON.stringify(fields)}, render: () => "" };`);
const typedFields = [
  { key: "enabled", label: "Enabled", type: "boolean", default: true },
  { key: "limit", label: "Limit", type: "number", default: 10, min: 1, max: 100, step: 5 },
  { key: "prefix", label: "Prefix", type: "text", default: "bmk", placeholder: "Enter prefix" },
];
const typedFile = join(paths.plugins, "srvtyped.ts");
await Bun.write(typedFile, `export default { id: "srvtyped", name: "Typed", settings: ${JSON.stringify(typedFields)}, render: () => "" };`);
const engineFile = join(paths.plugins, "srveng.ts");
await Bun.write(engineFile, `export const engine = { id: "srveng", name: "Eng", settings: ${JSON.stringify(fields)}, index: async () => {}, remove: async () => {}, query: async () => [] };`);

let finishSignIn = () => {};
const lastFailure = mock(async (_key: string) => undefined as any);
const clearFailure = mock(async (_key: string) => {});
const access = {
  signIn: mock((_id: string, _url: string) => new Promise<void>((done) => (finishSignIn = done))),
  withPage: mock(),
  capture: mock(async () => ({ dir: "/c", html: "/c/page.html", screenshot: "/c/shot.png", responses: [] }) satisfies Capture),
  lastFailure,
  clearFailure,
  deleteProfile: mock(async (_id: string) => {}),
} as unknown as Access;
const media = { save: mock(), usage: mock(async () => ({})), delete: mock(async (_id?: string) => {}) } as unknown as Media;
let searchIds: string[] = [];
// The real core for state and set; what touches bookmarks is stubbed.
const index: SearchIndex = Object.assign(createSearchIndex(), { upsert: mock(), remove: mock(async (_id: string) => {}), search: mock(async () => searchIds.map(id => ({ id, moments: [{ start: 8, end: 10 }, { start: 0, end: 4 }] }))) });
const sync = {
  start: mock(),
  run: mock(async (_id: string) => {}),
  cancel: mock((_id: string) => {}),
  test: mock(async () => ({ feeds: [], log: ["fake test"] })),
  log: mock(() => ["line 1"]),
} as unknown as Sync;

const server = serve({ access, media, index, sync }, 0);
afterAll(() => {
  server.stop();
  rmSync(engineFile); // the other files' search tests list every engine
  rmSync(typedFile, { force: true });
});
const api = (path: string, init?: RequestInit) => fetch(server.url + path, init);
const send = (method: string) => (path: string, body: unknown) => api(path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const post = send("POST");
const put = send("PUT");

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
  // Without a profile the sign-in is new; with one, another plugin's account shares it, but never two of one plugin.
  expect(await (await post("/api/accounts", { plugin: "srv" })).json()).toMatchObject({ id: "srv-2", profile: "default-2" });
  expect(await (await post("/api/accounts", { plugin: "srvbad", profile: "default" })).json()).toMatchObject({ id: "srvbad", profile: "default" });
  expect(access.signIn).toHaveBeenLastCalledWith("default", "https://srvbad.test/login");
  expect((await post("/api/accounts", { plugin: "srv", profile: "default" })).status).toBe(400);
  expect((await post("/api/accounts", { plugin: "srv", profile: "nowhere" })).status).toBe(400);
  for (const id of ["srv", "srv-2", "srvbad"]) store.deleteAccount(id); // frees "default" for e2e.test.ts, which shares this store
  expect((await post("/api/accounts", { plugin: "nope" })).status).toBe(400);
});

test("plugins list their login URL and whether they read single posts", async () => {
  expect(await (await api("/api/plugins")).json()).toContainEqual({ id: "srv", name: "SRV", loginUrl: "https://srv.test/login", canFetch: false, canSync: true, canImport: false, available: true });
});

test("plugin settings: the declaration with its values; saved by key, checked against the declaration; an engine's reindex field rebuilds its index", async () => {
  expect(await (await api("/api/plugins")).json()).toContainEqual({ id: "srvset", name: "Set", canFetch: false, canSync: false, canImport: false, available: true, settings: fields, values: { model: "small", boost: "on" } });
  const save = async (id: string, values: unknown) => {
    const res = await put(`/api/plugins/${id}/settings`, values);
    return res.ok ? res.json() : res.status;
  };
  expect(await save("srvset", { boost: "off" })).toEqual({ model: "small", boost: "off" });
  for (const bad of [{ model: "huge" }, { boost: "yes" }, { nope: 1 }]) expect(await save("srvset", bad)).toBe(400);
  for (const id of ["srv", "nope"]) expect(await save(id, {})).toBe(404); // srv declares none

  const reindex = spyOn(index, "reindex").mockResolvedValue();
  expect(await save("srvset", { model: "large" })).toEqual({ model: "large", boost: "off" }); // a platform has no index
  expect(await save("srveng", { boost: "off" })).toEqual({ model: "small", boost: "off" });
  expect(reindex).not.toHaveBeenCalled();
  expect(await save("srveng", { model: "large" })).toEqual({ model: "large", boost: "off" });
  expect(await save("srveng", { model: "large" })).toEqual({ model: "large", boost: "off" }); // unchanged
  expect(reindex.mock.calls).toEqual([["srveng"]]);
  reindex.mockRestore();
});

test("plugin settings: validates boolean, number (with min/max), and text fields", async () => {
  const save = async (values: unknown) => {
    const res = await put("/api/plugins/srvtyped/settings", values);
    return res.ok ? res.json() : res.status;
  };
  expect(await (await api("/api/plugins")).json()).toContainEqual(expect.objectContaining({
    id: "srvtyped",
    settings: typedFields,
    values: { enabled: true, limit: 10, prefix: "bmk" },
  }));

  expect(await save({ enabled: false, limit: 25, prefix: "notes" })).toEqual({ enabled: false, limit: 25, prefix: "notes" });
  expect(await save({ limit: 1 })).toEqual({ enabled: false, limit: 1, prefix: "notes" });
  expect(await save({ limit: 100 })).toEqual({ enabled: false, limit: 100, prefix: "notes" });
  expect(await save({ prefix: "" })).toEqual({ enabled: false, limit: 100, prefix: "" });

  for (const bad of [
    { enabled: "true" },
    { enabled: 1 },
    { limit: 0 },
    { limit: 101 },
    { limit: "25" },
    { limit: false },
    { prefix: 123 },
    { prefix: true },
  ]) {
    expect(await save(bad)).toBe(400);
  }
  // Rejected updates leave stored settings untouched.
  expect(await save({})).toEqual({ enabled: false, limit: 100, prefix: "" });
});

test("search: the Keyword engine is on, plugin engines are listed off, unknown ids are refused", async () => {
  expect((await (await api("/api/search")).json()).engines).toMatchObject([{ id: "keyword", enabled: true }, { id: "semantic", enabled: false }, { id: "srveng", name: "Eng", enabled: false, settings: fields }]);
  expect((await put("/api/search", { weights: { keyword: -1 } })).status).toBe(400);
  expect((await put("/api/search", { weights: { missing: 1 } })).status).toBe(400);
  expect((await put("/api/search", { engines: ["nope"] })).status).toBe(400);
  expect((await put("/api/search", { reranker: "nope" })).status).toBe(400);
  expect((await put("/api/search", { engines: "text" })).status).toBe(400);
});

test("the accounts list carries each account's identity and saved count", async () => {
  store.saveAccount({ id: "cnt", plugin: "srv", profile: "cnt", status: "idle", enabled: true, identity: { name: "Ann", handle: "@ann" } });
  store.saveAccount({ id: "cnt-2", plugin: "srv", profile: "cnt-2", status: "idle", enabled: true });
  for (const n of [1, 2]) store.saveBookmark(bookmark("cnt", "srv", n, "x"));
  const list = (await (await api("/api/accounts")).json()) as (Account & { count: number })[];
  expect(list.filter((a) => a.id.startsWith("cnt"))).toMatchObject([{ id: "cnt", count: 2, identity: { name: "Ann", handle: "@ann" } }, { id: "cnt-2", count: 0 }]);
  // A label names it; "" removes the label, and the name falls back to the identity, then to "<Platform> account <n>".
  const label = (id: string, label: string) => api(`/api/accounts/${id}`, { method: "PATCH", body: JSON.stringify({ label }), headers: { "Content-Type": "application/json" } }).then((r) => r.json() as Promise<Account>);
  expect(accountName(await label("cnt", " Work "), "SRV")).toBe("Work");
  expect(accountName(await label("cnt", ""), "SRV")).toBe("Ann");
  expect(accountName(store.account("cnt-2")!, "SRV")).toBe("SRV account 2");
  for (const id of ["cnt", "cnt-2"]) store.deleteAccount(id);
});

test("PATCH sets media, enabled, feedsOff and full independently; disabling cancels a run and enabling leaves it scheduled", async () => {
  store.saveAccount({ id: "sw", plugin: "srv", profile: "sw", status: "idle", enabled: true });
  const patch = async (body: unknown) => {
    const res = await api("/api/accounts/sw", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    return res.ok ? res.json() : res.status;
  };
  const media = { ...DEFAULT_MEDIA_POLICY, videos: true };
  expect(await patch({ media })).toMatchObject({ media, enabled: true });
  expect(await patch({ feedsOff: ["likes", "gone-feed"] })).toMatchObject({ media, enabled: true, feedsOff: ["likes", "gone-feed"] });
  expect(await patch({ full: true })).toMatchObject({ media, enabled: true, feedsOff: ["likes", "gone-feed"], full: true });
  (sync.run as any).mockClear();
  (sync.cancel as any).mockClear();
  expect(await patch({ enabled: false })).toMatchObject({ media, enabled: false, feedsOff: ["likes", "gone-feed"] });
  expect(sync.run).not.toHaveBeenCalled();
  expect(sync.cancel).toHaveBeenCalledWith("sw");
  const cleared = await patch({ enabled: true, media: null });
  expect(cleared).toMatchObject({ enabled: true, feedsOff: ["likes", "gone-feed"] });
  expect(cleared.media).toBeUndefined();
  expect(sync.run).not.toHaveBeenCalled();
  expect(await patch({ enabled: "yes" })).toBe(400);
  expect(await patch({ feedsOff: "likes" })).toBe(400);
  expect(await patch({ media: { enabled: true } })).toBe(400);
  expect(store.account("sw")).toEqual(cleared);
  expect((await post("/api/accounts/sw/cancel", {})).status).toBe(200);
  expect(sync.cancel).toHaveBeenCalledWith("sw");
  expect((await post("/api/accounts/nope/cancel", {})).status).toBe(404);
});

test("bookmarks render through plugins, escape, fall back, and follow search order", async () => {
  store.saveAccount({ id: "feed", plugin: "srv", profile: "feed", status: "idle", enabled: true });
  store.saveBookmark(bookmark("feed", "srv", 1, "hi <script>x</script>"));
  store.saveBookmark(bookmark("feed", "srvbad", 2, "bad <b>"));
  const feed: any[] = await (await api("/api/bookmarks?plugin=srv")).json();
  expect(feed[0].view).toEqual({ blocks: [{ kind: "custom", html: "<p class=card>hi &lt;script&gt;x&lt;/script&gt;</p>" }] });
  const bad: any[] = await (await api("/api/bookmarks?plugin=srvbad")).json();
  expect(bad[0].view).toEqual({ blocks: [{ kind: "text", content: "bad <b>" }] });
  searchIds = ["feed:1", "feed:2"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:1", "feed:2"]);
  searchIds = ["feed:2", "feed:1"];
  expect((await (await api("/api/bookmarks?q=x")).json()).map((b: any) => b.id)).toEqual(["feed:2", "feed:1"]);
  expect(await (await api("/api/bookmarks?q=x&limit=1&offset=1")).json()).toMatchObject([{ id: "feed:1", moments: [{ start: 8, end: 10 }, { start: 0, end: 4 }] }]);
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

test("each sort both ways with ties by id; X-Total-Count counts every match; offset pages see each row once", async () => {
  const row = (n: number, savedAt: string, createdAt: string | undefined, title: string | undefined, author: string | undefined, collections: string[], tags: string[]) =>
    store.saveBookmark({ ...bookmark("srt", "srt", n, title ? "text" : "Alpha", collections, tags), savedAt, createdAt, title, author });
  row(1, "2026-01-02", "2025-03", "beta", "ann", ["SrtA"], ["srt-t"]);
  row(2, "2026-01-02", "2025-03", undefined, "Ann", ["SrtA"], []); // shows its text, "Alpha"
  row(3, "2026-01-03", "2025-01", "Beta", "cy", ["SrtB"], ["srt-t"]);
  row(4, "2026-01-01", undefined, "gamma", undefined, ["SrtA", "SrtB"], []);
  row(5, "2026-01-03", "2025-02", "alpha", "Bo", [], ["srt-t"]);
  const desc = { saved: [5, 3, 2, 1, 4], posted: [4, 2, 1, 5, 3], title: [4, 3, 1, 5, 2], author: [3, 5, 2, 1, 4] };
  for (const [sort, order] of Object.entries(desc)) {
    const expected = order.map((n) => `srt:${n}`);
    expect(await ids(`/api/bookmarks?plugin=srt&sort=${sort}`)).toEqual(expected);
    expect(await ids(`/api/bookmarks?plugin=srt&sort=${sort}&dir=asc`)).toEqual(expected.toReversed());
    for (const dir of ["asc", "desc"]) {
      const pages = await Promise.all([0, 2, 4].map((offset) => ids(`/api/bookmarks?plugin=srt&sort=${sort}&dir=${dir}&limit=2&offset=${offset}`)));
      expect(pages.flat()).toEqual(dir === "desc" ? expected : expected.toReversed());
    }
  }
  expect(await ids("/api/bookmarks?plugin=srt")).toEqual(desc.posted.map((n) => `srt:${n}`)); // the default: posted, else saved

  const total = async (query: string) => (await api(`/api/bookmarks?plugin=srt&limit=1&${query}`)).headers.get("X-Total-Count");
  expect(await total("")).toBe("5");
  expect(await total("collection=SrtA")).toBe("3");
  expect(await total("tag=srt-t&collection=SrtB")).toBe("1");
  searchIds = ["srt:1", "flt:1", "srt:4", "srt:5"];
  expect(await total("q=x&collection=SrtA")).toBe("2");
  expect(await ids("/api/bookmarks?q=x&plugin=srt")).toEqual(["srt:1", "srt:4", "srt:5"]);
  expect(await ids("/api/bookmarks?q=x&plugin=srt&sort=saved&dir=asc")).toEqual(["srt:4", "srt:1", "srt:5"]);
  expect((await api("/api/bookmarks?sort=views")).status).toBe(400);
});

test("scope: any of several platforms or platform/collection pairs, with every tag on top; the total follows", async () => {
  store.saveBookmark(bookmark("sx", "scx", 1, "a", ["Bookmarks"], ["sc-a", "sc-b"]));
  store.saveBookmark(bookmark("sx", "scx", 2, "b", ["Likes"], ["sc-a"]));
  store.saveBookmark(bookmark("sy", "scy", 3, "c", ["Liked videos"], ["sc-a", "sc-b"]));
  store.saveBookmark(bookmark("sy", "scy", 4, "d", ["Watch later"], []));
  store.saveBookmark(bookmark("sy", "scy", 5, "e", ["AC/DC & co"], ["sc-b"]));
  store.saveBookmark(bookmark("sy", "scy", 6, "f", ["Likes"], [])); // the same name as an scx collection
  const both = async (query: string) => {
    const res = await api(`/api/bookmarks?${query}`);
    return [((await res.json()) as Bookmark[]).map((b) => b.id), res.headers.get("X-Total-Count")];
  };
  const scope = (...values: string[]) => values.map((v) => `scope=${encodeURIComponent(v)}`).join("&");
  expect(await both(scope("scx", "scy/Liked videos"))).toEqual([["sy:3", "sx:2", "sx:1"], "3"]);
  expect(await both(scope("scy/Liked videos", "scy/Watch later"))).toEqual([["sy:4", "sy:3"], "2"]);
  expect(await both(scope("scx/Likes"))).toEqual([["sx:2"], "1"]);
  expect(await both(scope("scy/AC/DC & co"))).toEqual([["sy:5"], "1"]);
  expect(await both(`${scope("scx", "scy")}&tag=sc-a&tag=sc-b`)).toEqual([["sy:3", "sx:1"], "2"]);
  expect(await both(`${scope("scx", "scy")}&plugin=scy&limit=1`)).toEqual([["sy:6"], "4"]);
  searchIds = ["sy:5", "sx:1", "sy:3", "sx:2"];
  expect(await both(`q=x&${scope("scx", "scy/AC/DC & co")}&tag=sc-b`)).toEqual([["sy:5", "sx:1"], "2"]);
});

test("one bookmark renders its detail view; PATCH normalises tags, removes notes, re-indexes", async () => {
  store.saveBookmark({ ...bookmark("one", "srv", 1, "hello"), note: "old" });
  expect((await (await api("/api/bookmarks/one:1")).json()).view).toEqual({ blocks: [{ kind: "custom", html: "<p class=detail>hello</p>" }] });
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

test("PATCH addTags and removeTags change the stored tags, so a stale view keeps another writer's tag", async () => {
  store.saveBookmark(bookmark("stale", "srv", 1, "t", [], ["old"]));
  const patch = (body: unknown) => api("/api/bookmarks/stale:1", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  await patch({ addTags: ["agent"] }); // written after the UI read ["old"]
  expect(await (await patch({ addTags: [" ui "], removeTags: ["old"] })).json()).toMatchObject({ tags: ["agent", "ui"] });
});

test("tags fold case: one spelling per edit, and DELETE removes any spelling", async () => {
  store.saveBookmark(bookmark("fold", "srv", 1, "t"));
  const patch = (body: unknown) => api("/api/bookmarks/fold:1", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  expect(await (await patch({ addTags: ["FoldProject", "foldproject"] })).json()).toMatchObject({ tags: ["FoldProject"] });
  await patch({ addTags: ["FoldTravel"] });
  expect((await api("/api/tags/foldtravel", { method: "DELETE" })).status).toBe(200);
  expect(store.bookmark("fold:1")!.tags).toEqual(["FoldProject"]);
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

test("media: traversal refused, ranges served, only passive types inline and never as a page", async () => {
  mkdirSync(join(paths.media, "acc"), { recursive: true });
  await Bun.write(join(paths.media, "acc/clip.mp4"), "0123456789");
  await Bun.write(join(paths.media, "../secret.txt"), "secret");
  // %2e%2e is normalised away before routing (404); encoded slashes reach the handler (403).
  for (const path of ["/media/..%2fsecret.txt", "/media/acc/..%2f..%2fsecret.txt", "/media/%2e%2e/secret.txt"])
    expect([403, 404]).toContain((await api(path)).status);
  expect(await (await api("/media/acc/clip.mp4")).text()).toBe("0123456789");
  const ranged = await api("/media/acc/clip.mp4", { headers: { Range: "bytes=2-5" } });
  expect([ranged.status, ranged.headers.get("content-type")]).toEqual([206, "video/mp4"]);
  expect(await ranged.text()).toBe("2345");

  for (const [name, type, disposition] of [["page.html", "application/octet-stream", "attachment"], ["logo.svg", "application/octet-stream", "attachment"], ["pic.png", "image/png", null]] as const) {
    await Bun.write(join(paths.media, "acc", name), "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>");
    const { headers } = await api(`/media/acc/${name}`);
    expect(["content-type", "content-disposition", "content-security-policy", "x-content-type-options"].map((h) => headers.get(h))).toEqual([type, disposition, "sandbox; default-src 'none'", "nosniff"]);
  }
});

test("files: stored by content in Added, deduped, capped, and pages or SVG never served inline", async () => {
  const upload = (...files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("file", f);
    return api("/api/files", { method: "POST", body: form });
  };
  const page = "<script>parent.document.title='pwned'</script>";
  const res = await upload(new File(["hello notes"], "../../notes.md", { type: "text/markdown" }), new File([page], "evil.html", { type: "text/html" }), new File([`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`], "x.svg", { type: "image/svg+xml" }), new File(["%PDF-1.4"], "a.pdf", { type: "application/pdf" }));
  const [md, evil, svg, pdf] = (await res.json()) as Bookmark[];
  expect(md).toMatchObject({ plugin: "files", title: "../../notes.md", text: "hello notes", collections: ["Added"] });
  expect(md!.attachments[0]!.path).toMatch(/^files\/[0-9a-f]{64}\.md$/); // the name never reaches the path
  expect((await upload(new File(["hello notes"], "copy.txt"))).status).toBe(200);
  expect(store.bookmarks({ plugin: "files" }).length).toBe(4); // same bytes, same bookmark

  for (const [b, name] of [[evil, "evil.html"], [svg, "x.svg"]] as const) {
    const { headers } = await api(b!.url);
    expect([headers.get("content-type"), headers.get("content-disposition")]).toEqual(["application/octet-stream", `attachment; filename*=UTF-8''${name}`]);
  }
  expect((await api(pdf!.url)).headers.get("content-type")).toBe("application/pdf");
  expect((await upload(new File([new Uint8Array(200 * 1024 * 1024 + 1)], "big.bin"))).status).toBe(413);
  expect((await upload()).status).toBe(400);
});

test("the UI cannot be framed", async () => {
  const res = await api("/");
  expect([res.status, res.headers.get("content-security-policy"), res.headers.get("x-frame-options")]).toEqual([200, "frame-ancestors 'none'", "DENY"]);
  expect(await res.text()).toContain('<div id="root"');
}, 60_000);

test("deleting an account removes everything; its profile goes with the last account in it", async () => {
  store.saveAccount({ id: "gone", plugin: "srv", profile: "shared", status: "idle", enabled: true });
  store.saveAccount({ id: "stays", plugin: "srvbad", profile: "shared", status: "idle", enabled: true });
  const photo = Bun.file(join(paths.media, "gone/photo.jpg"));
  await Bun.write(photo, "fixture");
  store.saveBookmark({ ...bookmark("gone", "srv", 1, "a"), attachments: [{ type: "image", url: "https://srv.test/photo.jpg", path: "gone/photo.jpg" }] });
  expect((await api("/api/accounts/gone", { method: "DELETE" })).status).toBe(200);
  expect(index.remove).toHaveBeenCalledWith("gone:1");
  expect(await photo.exists()).toBe(false);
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
  await client.connect(keyed(server.url));
  const text = (r: any) => JSON.parse(r.content[0].text);

  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(
    ["add_bookmark", "add_file", "browser_probe", "create_page", "delete_page", "edit_bookmark", "inspect", "list_bookmarks", "list_pages", "manage_account", "manage_search", "page_graph", "query_database", "read_bookmark", "read_page", "refresh_bookmark", "tag_bookmarks", "test_plugin", "update_page", "upsert_database_rows"],
  );

  expect(text(await client.callTool({ name: "test_plugin", arguments: { accountId: "feed" } }))).toEqual({ feeds: [], log: ["fake test"] });
  const fakeFailure = { dir: "/f", url: "https://x.com/i/bookmarks", capturedAt: new Date().toISOString(), error: "no timeline response", html: "/f/page.html", screenshot: "/f/page.png", responses: [] };
  (sync.test as any).mockResolvedValueOnce({ feeds: [], log: ["boom"], error: "no timeline response" });
  lastFailure.mockResolvedValueOnce(fakeFailure);
  expect(text(await client.callTool({ name: "test_plugin", arguments: { accountId: "feed" } }))).toEqual({
    feeds: [], log: ["boom"], error: "no timeline response", lastFailure: fakeFailure,
  });

  lastFailure.mockResolvedValueOnce(fakeFailure);
  const inspected = text(await client.callTool({ name: "inspect", arguments: { accountId: "feed" } }));
  expect(inspected.pluginFile).toBe(join(paths.plugins, "srv.ts"));
  expect(inspected.log).toEqual(["line 1"]);
  expect(inspected.lastFailure).toEqual(fakeFailure);

  await client.callTool({ name: "browser_probe", arguments: { url: "https://example.org/docs", script: "log('hi'); return 42;", keepOpen: true } });
  expect(access.capture).toHaveBeenLastCalledWith(undefined, "https://example.org/docs", { waitMs: undefined, scrolls: undefined, script: "log('hi'); return 42;", keepOpen: true, sessionId: undefined, close: undefined });

  expect(text(await client.callTool({ name: "manage_search", arguments: {} })).engines[0]).toMatchObject({ id: "keyword", enabled: true });
  const set = (args: Record<string, unknown>) => client.callTool({ name: "manage_search", arguments: args });
  expect(text(await set({ engines: ["keyword"], weights: { keyword: 0.5 }, settings: { id: "srveng", values: { boost: "on" } } })).engines).toMatchObject([{ id: "keyword", enabled: true, weight: 0.5 }, { id: "semantic", enabled: false }, { id: "srveng", enabled: false, values: { boost: "on" } }]);
  expect((await set({ engines: ["nope"], settings: { id: "srveng", values: { boost: "off" } } })).isError).toBe(true);
  expect(store.setting("settings:srveng", {})).toMatchObject({ boost: "on" });

  store.saveBookmark(bookmark("mcp", "mcp", 1, "x".repeat(500), [], ["kept"]));
  store.saveBookmark(bookmark("mcp", "mcp", 2, "two"));
  store.saveBookmark(bookmark("mcp", "mcp", 3, "three"));
  const list = async (args: Record<string, unknown>) => text(await client.callTool({ name: "list_bookmarks", arguments: { plugin: "mcp", ...args } }));
  searchIds = ["mcp:2"];
  expect(await list({ query: "match" })).toMatchObject([{ id: "mcp:2", moments: [{ start: 8, end: 10 }, { start: 0, end: 4 }] }]);
  expect((await list({ untagged: true })).map((r: any) => r.id)).toEqual(["mcp:3", "mcp:2"]);
  expect((await list({ untagged: true, offset: 1 })).map((r: any) => r.id)).toEqual(["mcp:2"]);
  expect((await list({ tag: "kept" }))[0].text).toHaveLength(300);
  const page = { compact: true, containsAll: ["T"], containsAny: ["two", "three"], excludeAny: ["%"], limit: 1 };
  expect(await list(page)).toEqual({ rows: [{ id: "mcp:3", preview: "three" }], nextOffset: 1 });
  expect(await list({ ...page, offset: 1 })).toEqual({ rows: [{ id: "mcp:2", preview: "two" }], nextOffset: null });
  expect(await list({ ...page, excludeAny: ["three"] })).toMatchObject({ rows: [{ id: "mcp:2" }], nextOffset: null });

  expect(text(await client.callTool({ name: "read_bookmark", arguments: { id: "mcp:1" } })).text).toHaveLength(500);
  const tag = (args: Record<string, unknown>) => client.callTool({ name: "tag_bookmarks", arguments: args });
  expect(text(await tag({ ids: ["mcp:1", "mcp:2"], add: [" ai ", "ui"] }))).toEqual([{ id: "mcp:1", tags: ["kept", "ai", "ui"] }, { id: "mcp:2", tags: ["ai", "ui"] }]);
  expect(text(await tag({ ids: ["mcp:1"], remove: ["kept", "ai"] }))).toEqual([{ id: "mcp:1", tags: ["ui"] }]);
  expect(index.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mcp:1", tags: ["ui"] }));
  expect((await list({ untagged: true })).map((r: any) => r.id)).toEqual(["mcp:3"]);
  expect((await list({ tag: ["ui", "ai"], scope: ["mcp"], sort: "saved", dir: "asc" })).map((r: any) => r.id)).toEqual(["mcp:2"]);
  expect((await tag({ ids: ["mcp:3", "mcp:nope"], add: ["x"] })).isError).toBe(true);
  expect(store.bookmark("mcp:3")!.tags).toEqual([]);
  await client.close();
});

test("MCP: an agent adds a new platform end to end", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url));
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const listed = async (id: string) => (await call("inspect")).plugins.find((p: any) => p.id === id);

  await Bun.write(join(paths.plugins, "srvbroken.ts"), 'export default {\n  id: "srvbroken",,\n};');
  expect(await listed("srv")).toEqual({ id: "srv", name: "SRV", loginUrl: "https://srv.test/login", file: join(paths.plugins, "srv.ts"), loads: true });
  expect(await listed("srvbroken")).toMatchObject({ id: "srvbroken", loads: false, error: expect.stringContaining('line 2:19 Expected identifier but found ","') });
  rmSync(join(paths.plugins, "srvbroken.ts"));

  const overview = await call("inspect");
  await Bun.write(join(overview.personalPluginsDir, "srvadd.ts"), plugin("srvadd", "return html`a`;"));
  expect(await listed("srvadd")).toMatchObject({ name: "SRVADD", loginUrl: "https://srvadd.test/login", loads: true });

  expect(await call("manage_account", { action: "connect", plugin: "srvadd" })).toEqual({ id: "srvadd", plugin: "srvadd", profile: "default", status: "needs_auth", enabled: true, uid: expect.any(String) });
  expect(access.signIn).toHaveBeenLastCalledWith("default", "https://srvadd.test/login");
  finishSignIn();
  await Bun.sleep(20);
  expect((await call("inspect")).accounts.find((a: Account) => a.id === "srvadd")).toMatchObject({ status: "idle" });

  expect(await call("test_plugin", { accountId: "srvadd" })).toEqual({ feeds: [], log: ["fake test"] });
  (sync.run as any).mockClear();
  expect(await call("manage_account", { action: "resume", accountId: "srvadd" })).toMatchObject({ id: "srvadd", status: "idle" });
  expect(sync.run).toHaveBeenCalledWith("srvadd");
  store.deleteAccount("srvadd"); // frees "default" for e2e.test.ts
  await client.close();
});

test("clips append to the latest note and preserve a navigable source", async () => {
  const source = { ...bookmark("clip", "youtube", 1, "Source"), id: "clip:%|]", url: "https://www.youtube.com/watch?v=one", note: "Draft" };
  store.saveBookmark(source);
  const clip = (text: string, destination: object) => post(`/api/bookmarks/${encodeURIComponent(source.id)}/clips`, { text, seconds: 65.5, destination });
  const created = await clip("First\nline", { kind: "new", title: "Reading" });
  expect(created.status).toBe(200);
  const { page } = await created.json();
  expect(page.markdown).toContain("> First\n> line");
  expect(page.markdown).toContain("[[bookmark:clip:%25%7C%5D]] [1:05](https://www.youtube.com/watch?v=one&t=65)");
  const results = await Promise.all(["Second", "Third"].map(text => clip(text, { kind: "page", id: page.id })));
  expect(results.map(r => r.status)).toEqual([200, 200]);
  const saved = await (await api(`/api/pages/${page.id}`)).json();
  expect(saved.markdown).toStartWith(page.markdown);
  expect(saved.markdown).toContain("> Second");
  expect(saved.markdown).toContain("> Third");
  expect((await clip("Fourth", { kind: "bookmark" })).status).toBe(200);
  const patch = send("PATCH");
  expect((await patch(`/api/bookmarks/${encodeURIComponent(source.id)}`, { expectedNote: "Draft", note: "Stale edit" })).status).toBe(409);
  expect(store.bookmark(source.id)?.note).toStartWith("Draft\n\n> Fourth");
  expect((await patch(`/api/pages/${page.id}`, { revision: page.revision, markdown: "Stale edit" })).status).toBe(409);
  expect((await (await api(`/api/pages/${page.id}`)).json()).markdown).toBe(saved.markdown);
});

test("auto-tag reviews existing tags and preserves later manual edits", async () => {
  const example = bookmark("retention", "srv", 1, "bonsai juniper pruning miniature trees", [], ["Bonsai"]);
  const pending = bookmark("retention", "srv", 2, "juniper pruning miniature trees");
  const all = [example, pending];
  try {
    all.forEach(b => store.saveBookmark(b));
    const reviews = await (await api("/api/auto-tags")).json() as { id: string; tag: string }[];
    const suggestion = reviews.find(r => r.id === pending.id);
    expect(suggestion?.tag).toBe("Bonsai");
    const apply = () => post("/api/auto-tags", { suggestions: [suggestion] }).then(r => r.json());
    expect(await apply()).toEqual({ applied: 1 });
    expect(store.bookmark(pending.id)?.tags).toEqual(["Bonsai"]);
    expect(await apply()).toEqual({ applied: 0 });
  } finally {
    all.forEach(b => store.deleteBookmark(b));
  }
});

test("a bulk edit skips ids that are gone; deleting one that is gone is still a 404", async () => {
  store.saveBookmark(bookmark("blk", "srv", 1, "bulk"));
  expect(await (await post("/api/bookmarks/bulk", { ids: ["blk:1", "blk:2"], archived: true })).json()).toEqual({ count: 1 });
  expect((await api("/api/bookmarks/blk:2", { method: "DELETE" })).status).toBe(404);
});
