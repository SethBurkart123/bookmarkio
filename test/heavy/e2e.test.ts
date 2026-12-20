// The whole product loop with every real section: Camoufox, sync, media, EmbeddingGemma, HTTP, SSE and MCP.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keyed } from "../mcp";
import { createAccess } from "../../src/access";
import type { Account, AppEvent, Facets, RenderedBookmark } from "../../src/contracts";
import { createMedia } from "../../src/media";
import { paths } from "../../src/paths";
import { createSearchIndex } from "../../src/search";
import { serve } from "../../src/server";
import { createSync } from "../../src/sync";

setDefaultTimeout(180_000); // first EmbeddingGemma load and a Camoufox launch per sync

// ---- fixture site: cookie login, two cursor-paginated JSON lists, images ----

const POSTS: Record<string, { text: string; author: string }> = {
  p1: { text: "My sourdough starter finally rose after feeding it rye flour twice a day", author: "baker" },
  p2: { text: "A neural network that cuts out every object in a photograph, pixel by pixel", author: "vision" },
  p3: { text: "Marathon training in cold weather: layers, gloves and slower easy runs", author: "runner" },
  p4: { text: "How to repot a fiddle leaf fig without shocking the roots", author: "plants" },
  p5: { text: "Rust's borrow checker explained with hand-drawn diagrams", author: "crab" },
  p6: { text: "Kyoto in November, maple leaves before the crowds arrive", author: "travel" },
  p7: { text: "Container queries let a card change layout by its own width", author: "css" },
};
const LISTS: Record<string, string[]> = { bookmarks: ["p1", "p2", "p3", "p4"], likes: ["p3", "p4", "p5"] };
let shape: 1 | 2 = 1;

const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/login")
      return new Response("<p>signed in</p>", { headers: { "content-type": "text/html", "set-cookie": "session=ok; Path=/; Max-Age=86400" } });
    if (url.pathname === "/") // what a real page does: loads the list with fetch
      return new Response(`<p>saved</p><script>fetch("/api/list/bookmarks").then((r) => r.json())</script>`, { headers: { "content-type": "text/html" } });
    if (url.pathname.startsWith("/img/")) return new Response(`image bytes of ${url.pathname}`, { headers: { "content-type": "image/png" } });
    const list = LISTS[url.pathname.replace("/api/list/", "")];
    if (!list) return new Response("not found", { status: 404 });
    if (!req.headers.get("cookie")?.includes("session=ok")) return Response.json({ error: "login required" }, { status: 401 });
    const from = Number(url.searchParams.get("cursor") ?? 0);
    const page = list.slice(from, from + 2).map((id) => ({ id, ...POSTS[id]!, image: `${url.origin}/img/${id}.png` }));
    const next = from + 2 < list.length ? String(from + 2) : null;
    return Response.json(
      shape === 1
        ? { items: page, next }
        : { data: { entries: page.map((p) => ({ rest_id: p.id, full_text: p.text, user: { screen_name: p.author }, media_url: p.image })) }, cursor: next },
    );
  },
});
const BASE = site.url.origin;

// ---- fixture plugin: in-page fetch, NeedsAuth on 401, distinct card and detail views ----

const PARSE_V1 = `const items = body.items.map((p) => ({ externalId: p.id, text: p.text, author: p.author, image: p.image })); const next = body.next;`;
const PARSE_V2 = `const items = body.data.entries.map((p) => ({ externalId: p.rest_id, text: p.full_text, author: p.user.screen_name, image: p.media_url })); const next = body.cursor;`;
const pluginSource = (parse: string, id = "e2efix", loginPath = "/login") => `import { NeedsAuth, html, mediaSrc } from "${join(import.meta.dir, "../../src/contracts.ts")}";
const BASE = "${BASE}";
export default {
  id: "${id}",
  name: "Fixture",
  loginUrl: BASE + "${loginPath}",
  feeds: () => [{ id: "bookmarks", name: "Bookmarks" }, { id: "likes", name: "Likes" }],
  async *sync(ctx, feed) {
    await ctx.page.goto(BASE + "/");
    for (let cursor = "0"; cursor; ) {
      const { status, body } = await ctx.page.evaluate(async (url) => {
        const r = await fetch(url);
        return { status: r.status, body: r.ok ? await r.json() : null };
      }, BASE + "/api/list/" + feed.id + "?cursor=" + cursor);
      if (status === 401) throw new NeedsAuth("session expired");
      if (status !== 200) throw new Error("HTTP " + status);
      ${parse}
      ctx.log(feed.name + ": " + items.length + " items at cursor " + cursor);
      for (const p of items) yield { ...p, url: BASE + "/p/" + p.externalId, attachments: [{ type: "image", url: p.image }] };
      cursor = next;
    }
  },
  render(b, view) {
    return view === "card"
      ? html\`<article class="fx-card"><p>\${b.text}</p></article>\`
      : html\`<article class="fx-detail"><b>\${b.author}</b><p>\${b.text}</p>\${b.attachments.map((a) => html\`<img src="\${mediaSrc(a)}">\`)}<a href="\${b.url}">open</a></article>\`;
  },
};
`;
await Bun.write(join(paths.plugins, "e2efix.ts"), pluginSource(PARSE_V1));
// Another platform behind the same login; its own sign-in page sets no cookie.
await Bun.write(join(paths.plugins, "e2efix2.ts"), pluginSource(PARSE_V1, "e2efix2", "/"));

// ---- the real sections; only the headed sign-in window is replaced by setting the cookie headlessly ----

const realAccess = createAccess();
const access = { ...realAccess, signIn: (profile: string, url: string) => realAccess.withPage(profile, async (page) => void (await page.goto(url))) };
const index = createSearchIndex();
const media = createMedia();
const sync = createSync({ access, media, index });
const server = serve({ access, media, index, sync }, 0);
const ID = "e2efix";
const ID2 = "e2efix2";

const api = (path: string, init?: RequestInit) => fetch(server.url + path, init);
const getJson = async <T = any>(path: string): Promise<T> => (await api(path)).json() as Promise<T>;
const send = (method: string, path: string, body?: unknown) =>
  api(path, { method, body: JSON.stringify(body ?? {}), headers: { "Content-Type": "application/json" } }).then((r) => r.json());
const fixtureBookmarks = () => getJson<RenderedBookmark[]>("/api/bookmarks?plugin=e2efix&limit=200");

async function until<T>(what: string, check: () => T | Promise<T>, ms = 120_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await Bun.sleep(100)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

// Every event the server streams, for step 6 and to see when a sync run ends.
const events: AppEvent[] = [];
const stream = new AbortController();
void (async () => {
  const res = await api("/api/events", { signal: stream.signal });
  let buffer = "";
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop()!;
    for (const block of blocks) if (block.startsWith("data: ")) events.push(JSON.parse(block.slice(6)));
  }
})().catch(() => {});
await until("the event stream", () => api("/api/health").then((r) => r.ok));

/** The account as it was at the end of the first sync run that started after event number `from`. */
function runEnded(from: number, id = ID): Account | undefined {
  const states = events.slice(from).flatMap((e) => (e.type === "account" && e.account.id === id ? [e.account] : []));
  const started = states.findIndex((a) => a.status === "syncing");
  return started < 0 ? undefined : states.slice(started).find((a) => a.status !== "syncing");
}
async function syncOverHttp(path = `/api/accounts/${ID}/sync`) {
  const from = events.length;
  await send("POST", path);
  return until(`a sync run after POST ${path}`, () => runEnded(from));
}

const timings: Record<string, number> = {};
afterAll(async () => {
  console.log("e2e timings (ms):", timings);
  await index.set({ engines: ["keyword"] });
  stream.abort();
  await server.stop();
  site.stop(true);
});

test("1-2. creating an account signs in and syncs every post once, rendered, with collection facets", async () => {
  const t = performance.now();
  const from = events.length;
  expect(await send("POST", "/api/accounts", { plugin: "e2efix" })).toMatchObject({ id: ID, profile: "default", status: "needs_auth" });
  expect(await until("first sync", () => runEnded(from))).toMatchObject({ status: "idle" });
  timings.firstSync5Posts = performance.now() - t;

  const stored = await fixtureBookmarks();
  expect(stored.map((b) => b.externalId).sort()).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  const collections = Object.fromEntries(stored.map((b) => [b.externalId, b.collections.sort()]));
  expect(collections).toEqual({ p1: ["Bookmarks"], p2: ["Bookmarks"], p3: ["Bookmarks", "Likes"], p4: ["Bookmarks", "Likes"], p5: ["Likes"] });
  expect(stored.every((b) => JSON.stringify(b.view).includes(`<article class=\\"fx-card\\">`))).toBe(true);

  const detail = await getJson<RenderedBookmark>(`/api/bookmarks/${ID}:p3`);
  expect(detail.view.blocks[0]?.kind === "custom" && detail.view.blocks[0].html).toContain(`<article class="fx-detail"><b>runner</b>`);

  const facets = await getJson<Facets>("/api/facets");
  expect(facets.plugins.find((p) => p.id === "e2efix")).toEqual({
    id: "e2efix", name: "Fixture", count: 5, collections: [{ name: "Bookmarks", count: 4 }, { name: "Likes", count: 3 }],
  });
});

test("2b. an account of another plugin joins profile default and syncs on the login already there", async () => {
  const from = events.length;
  expect(await send("POST", "/api/accounts", { plugin: ID2, profile: "default" })).toMatchObject({ id: ID2, profile: "default", status: "needs_auth" });
  expect(await until("the second account's first sync", () => runEnded(from, ID2))).toMatchObject({ status: "idle" });
  expect(await getJson<RenderedBookmark[]>(`/api/bookmarks?plugin=${ID2}`)).toHaveLength(5);
});

test("3. images are downloaded and served", async () => {
  const stored = await until("every image saved", async () => {
    const all = await fixtureBookmarks();
    return all.every((b) => b.attachments[0]?.path) ? all : undefined;
  });
  const p2 = stored.find((b) => b.externalId === "p2")!;
  expect(await (await api(`/media/${p2.attachments[0]!.path}`)).text()).toBe("image bytes of /img/p2.png");
  const p2Detail = await getJson<RenderedBookmark>(`/api/bookmarks/${ID}:p2`);
  expect(p2Detail.view.blocks[0]?.kind === "custom" && p2Detail.view.blocks[0].html).toContain(`src="/media/${p2.attachments[0]!.path}"`);
  expect((await getJson("/api/media/usage")).accounts[ID]).toBeGreaterThan(0);
});

test("4. a query sharing no words with a post finds it first", async () => {
  await index.set({ engines: ["keyword", "semantic"] });
  const t = performance.now();
  for (const b of await fixtureBookmarks()) await index.upsert(b); // resolves once each is embedded
  timings.indexWait = performance.now() - t;
  const ranked = await getJson<RenderedBookmark[]>("/api/bookmarks?plugin=e2efix&q=" + encodeURIComponent("AI image segmentation"));
  expect(ranked[0]?.externalId).toBe("p2");
});

test("5. tags and notes are saved, filterable and searchable", async () => {
  const t = performance.now();
  const saved = await send("PATCH", `/api/bookmarks/${ID}:p4`, { tags: ["houseplants"], note: "ask grandma about the quokka pot" });
  expect(saved).toMatchObject({ tags: ["houseplants"], note: "ask grandma about the quokka pot" });
  expect((await getJson<RenderedBookmark[]>("/api/bookmarks?tag=houseplants")).map((b) => b.id)).toEqual([`${ID}:p4`]);
  expect((await getJson<RenderedBookmark[]>("/api/bookmarks?plugin=e2efix&q=quokka"))[0]!.id).toBe(`${ID}:p4`);
  timings.patchToSearchable = performance.now() - t;
});

test("6. the event stream carried account and bookmark events", () => {
  expect(events.some((e) => e.type === "account" && e.account.id === ID && e.account.status === "syncing")).toBe(true);
  expect(events.some((e) => e.type === "bookmark" && e.id === `${ID}:p4`)).toBe(true);
});

test("7. an expired session asks for sign-in, and signing in recovers", async () => {
  await access.withPage("default", (page) => page.context().clearCookies());
  expect(await syncOverHttp()).toMatchObject({ status: "needs_auth" });
  const recovered = await syncOverHttp(`/api/accounts/${ID}/signin`);
  expect(recovered).toMatchObject({ status: "idle" });
  expect(recovered.lastError).toBeUndefined();
});

test("8. a broken plugin pauses the account and an agent repairs it over MCP", async () => {
  const t = performance.now();
  shape = 2;
  LISTS.bookmarks!.unshift("p6");
  LISTS.likes!.unshift("p7");
  expect(await syncOverHttp()).toMatchObject({ status: "idle", lastError: expect.stringContaining("undefined") });
  expect(await syncOverHttp()).toMatchObject({ status: "idle" });
  const paused = await syncOverHttp();
  expect(paused.status).toBe("paused");
  timings.threeFailedSyncs = performance.now() - t;

  const client = new Client({ name: "e2e-agent", version: "1" });
  await client.connect(keyed(server.url));
  const call = async (name: string, args: Record<string, unknown>) => {
    const result: any = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };

  const inspected = await call("inspect", { accountId: ID });
  expect(inspected.lastError).toBe(paused.lastError);
  expect(inspected.log.join("\n")).toContain("failed:");
  expect(await Bun.file(inspected.pluginFile).text()).toContain("body.items.map");

  const capture = await call("browser_probe", { accountId: ID, url: BASE + "/", waitMs: 500 });
  const response = capture.responses.find((r: any) => r.url.includes("/api/list/bookmarks"));
  expect(response.status).toBe(200);
  expect((await Bun.file(response.file).json()).data.entries[0]).toMatchObject({ rest_id: "p6", user: { screen_name: "travel" } });

  await Bun.write(inspected.pluginFile, pluginSource(PARSE_V2));
  const dry = await call("test_plugin", { accountId: ID, limit: 2 });
  expect(dry.error).toBeUndefined();
  expect(dry.feeds.map((f: any) => [f.feed.name, f.items.map((i: any) => i.externalId)])).toEqual([
    ["Bookmarks", ["p6", "p1"]],
    ["Likes", ["p7", "p3"]],
  ]);

  const from = events.length;
  await call("manage_account", { action: "resume", accountId: ID });
  expect(await until("the resumed sync", () => runEnded(from))).toMatchObject({ status: "idle" });
  await client.close();
  timings.repairLoop = performance.now() - t;

  const stored = await fixtureBookmarks();
  expect(stored.map((b) => b.externalId).sort()).toEqual(["p1", "p2", "p3", "p4", "p5", "p6", "p7"]);
  expect(stored.find((b) => b.externalId === "p4")).toMatchObject({ tags: ["houseplants"], note: "ask grandma about the quokka pot" });
});

test("9. deleting the account leaves nothing behind", async () => {
  await until("p6 and p7 media and index", async () => (await fixtureBookmarks()).every((b) => b.attachments[0]?.path));
  for (const b of await fixtureBookmarks()) await index.upsert(b);
  expect(await send("DELETE", `/api/accounts/${ID}`)).toEqual({});
  expect(await fixtureBookmarks()).toEqual([]);
  expect(existsSync(join(paths.media, ID))).toBe(false);
  expect(existsSync(join(paths.profiles, "default"))).toBe(true); // still signed in for e2efix2
  expect((await index.search("sourdough rye flour")).filter(({ id }) => id.startsWith(`${ID}:`))).toEqual([]);
  expect(await send("DELETE", `/api/accounts/${ID2}`)).toEqual({});
  expect(existsSync(join(paths.profiles, "default"))).toBe(false);
});
