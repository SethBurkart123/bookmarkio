import { afterAll, expect, test } from "bun:test";
import type { Bookmark } from "../src/contracts";
import { serve, type Deps } from "../src/server";
import { store } from "../src/store";

const server = serve({} as Deps, 0);
afterAll(() => server.stop());
const get = async (path: string) => (await fetch(server.url + path)).json();

const bookmark = (plugin: string, n: number, author?: string): Bookmark => ({
  id: `${plugin}:${n}`, accountId: plugin, plugin, externalId: String(n), url: `https://x/${n}`, text: "", author, savedAt: `2026-01-0${n}T00:00:00Z`, attachments: [], meta: {}, collections: [], tags: [],
});
store.saveBookmark(bookmark("x", 1, "Zelda_Lovelace"));
store.saveBookmark(bookmark("x", 2, "Zelda_Lovelace"));
store.saveBookmark({ ...bookmark("youtube", 3, "ZeldaXLovelace"), meta: { channelAvatar: "https://a/face.jpg" } });
store.saveBookmark(bookmark("x", 4));
store.saveBookmark({
  ...bookmark("substack", 5, "Hypatia Creator"),
  creator: { name: "Hypatia Creator", handle: "hypatia", avatar: "https://a/hypatia-creator.jpg" },
});
store.saveBookmark({
  ...bookmark("bluesky", 6, "Hypatia Legacy"),
  creator: { name: "Hypatia Legacy", avatar: "https://a/creator-wins.jpg" },
  meta: { avatar: "https://a/legacy-meta.jpg" },
});

test("creators: distinct plugin and author, any case, most saved first, wildcards literal, no empty authors, with a face", async () => {
  expect(await get("/api/creators?q=zelda")).toEqual([
    { plugin: "x", author: "Zelda_Lovelace", count: 2, avatar: null },
    { plugin: "youtube", author: "ZeldaXLovelace", count: 1, avatar: "https://a/face.jpg" },
  ]);
  expect(await get("/api/creators?q=a_l")).toEqual([{ plugin: "x", author: "Zelda_Lovelace", count: 2, avatar: null }]);
  expect(await get("/api/creators?limit=1")).toHaveLength(1);
  expect((await get("/api/creators")).every((c: { author: string }) => c.author)).toBe(true);
});

test("creators: reads first-class creator.avatar and prefers it over legacy meta fields", async () => {
  expect(await get("/api/creators?q=hypatia")).toEqual([
    { plugin: "substack", author: "Hypatia Creator", count: 1, avatar: "https://a/hypatia-creator.jpg" },
    { plugin: "bluesky", author: "Hypatia Legacy", count: 1, avatar: "https://a/creator-wins.jpg" },
  ]);
});

test("bookmarks filter by author, combined with the other filters", async () => {
  const ids = async (query: string) => ((await get(`/api/bookmarks?${query}`)) as Bookmark[]).map((b) => b.id);
  expect(await ids("author=Zelda_Lovelace")).toEqual(["x:2", "x:1"]);
  expect(await ids("author=ZeldaXLovelace&plugin=x")).toEqual([]);
  expect(await ids("authorHas=zelda&notScope=youtube&posted=2026-01-01..2026-01-02")).toEqual(["x:2", "x:1"]);
  expect((await fetch(server.url + "/api/bookmarks?posted=2026-1-1..")).status).toBe(400);
});
