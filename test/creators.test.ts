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
store.saveBookmark(bookmark("x", 1, "Ada_Lovelace"));
store.saveBookmark(bookmark("x", 2, "Ada_Lovelace"));
store.saveBookmark(bookmark("youtube", 3, "AdaXLovelace"));
store.saveBookmark(bookmark("x", 4));

test("creators: distinct plugin and author, any case, most saved first, wildcards literal, no empty authors", async () => {
  expect(await get("/api/creators?q=ada")).toEqual([
    { plugin: "x", author: "Ada_Lovelace", count: 2 },
    { plugin: "youtube", author: "AdaXLovelace", count: 1 },
  ]);
  expect(await get("/api/creators?q=a_l")).toEqual([{ plugin: "x", author: "Ada_Lovelace", count: 2 }]);
  expect(await get("/api/creators?limit=1")).toHaveLength(1);
  expect(await get("/api/creators")).toHaveLength(2);
});

test("bookmarks filter by author, combined with the other filters", async () => {
  const ids = async (query: string) => ((await get(`/api/bookmarks?${query}`)) as Bookmark[]).map((b) => b.id);
  expect(await ids("author=Ada_Lovelace")).toEqual(["x:2", "x:1"]);
  expect(await ids("author=AdaXLovelace&plugin=x")).toEqual([]);
});
