import { beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import type { Account, AppEvent, Bookmark } from "../src/contracts";
import { html } from "../src/contracts";
import { loadPlugin, pluginFile } from "../src/plugins";
import { store, subscribe } from "../src/store";

const account = (id: string): Account => ({ id, plugin: "x", profile: id, status: "idle", enabled: true });
const bookmark = (accountId: string, externalId: string, savedAt: string, patch: Partial<Bookmark> = {}): Bookmark => ({
  id: `${accountId}:${externalId}`,
  accountId,
  externalId,
  plugin: "x",
  url: `https://x.com/${externalId}`,
  text: `post ${externalId}`,
  savedAt,
  attachments: [],
  meta: { n: 1 },
  collections: [],
  tags: [],
  ...patch,
});

test("accounts and bookmarks round trip", () => {
  const a = { ...account("f-roundtrip"), lastError: "boom" };
  const b = bookmark(a.id, "1", "2026-01-01T00:00:00Z");
  store.saveAccount(a);
  store.saveBookmark(b);
  expect(store.account(a.id)).toEqual(a);
  expect(store.has(b.id)).toBe(true);
  expect(store.bookmarks({ accountId: a.id })).toEqual([b]);
  expect(store.bookmark(b.id)).toEqual(b);
  expect(store.bookmark("f-roundtrip:nope")).toBeUndefined();
  store.setSetting("f-setting", { on: true });
  expect(store.setting<unknown>("f-setting", null)).toEqual({ on: true });
  expect(store.setting("f-missing", 7)).toBe(7);
});

test("bookmarks are newest first, and ids keep their order", () => {
  const id = "f-order";
  store.saveAccount(account(id));
  const [old, mid, recent] = ["2026-01-01", "2026-02-01", "2026-03-01"].map((d, i) => bookmark(id, `${i}`, d));
  for (const b of [mid, recent, old]) store.saveBookmark(b!);
  expect(store.bookmarks({ accountId: id }).map((b) => b.id)).toEqual([recent!.id, mid!.id, old!.id]);
  expect(store.bookmarks({ accountId: id, limit: 1, offset: 1 }).map((b) => b.id)).toEqual([mid!.id]);
  expect(store.bookmarks({ ids: [old!.id, "nope", recent!.id] }).map((b) => b.id)).toEqual([old!.id, recent!.id]);
});

test("bookmarks filter by collection and tag", () => {
  const id = "f-filter";
  store.saveAccount(account(id));
  const both = bookmark(id, "1", "2026-01-02", { collections: ["Bookmarks", "Likes"], tags: ["ui"] });
  const likes = bookmark(id, "2", "2026-01-01", { collections: ["Likes"], tags: ["ai", "ui"] });
  for (const b of [both, likes]) store.saveBookmark(b);
  const found = (q: object) => store.bookmarks({ accountId: id, ...q }).map((b) => b.externalId);
  expect(found({ collection: "Likes" })).toEqual(["1", "2"]);
  expect(found({ collection: "Bookmarks" })).toEqual(["1"]);
  expect(found({ tag: "ai" })).toEqual(["2"]);
  expect(found({ collection: "Bookmarks", tag: "ui" })).toEqual(["1"]);
  expect(found({ tag: "nope" })).toEqual([]);
});

// Three posts: posted in Jan, Feb and Mar (the last only saved), each with something to tell it apart.
const query = (q: object) => store.bookmarks({ accountId: "f-query", ...q }).map((b) => b.externalId);
beforeAll(() => {
  const id = "f-query";
  store.saveAccount(account(id));
  const video = { type: "video" as const, url: "https://v" };
  store.saveBookmark(bookmark(id, "jan", "2026-03-10T09:00:00Z", { createdAt: "2026-01-15T23:00:00Z", author: "Mary Somerville (@mary)", collections: ["Likes"], tags: ["ai"], attachments: [video] }));
  store.saveBookmark(bookmark(id, "feb", "2026-02-20T00:00:00Z", { createdAt: "2026-02-01T00:00:00Z", author: "Grace (@hopper)", tags: ["ui"], attachments: [{ type: "image", url: "https://i" }] }));
  store.saveBookmark(bookmark(id, "mar", "2026-03-31T23:59:59Z", { author: "100%_real" }));
});

test("posted: a range of days, both included, posted else saved", () => {
  expect(query({ posted: "2026-01-15..2026-02-01" })).toEqual(["feb", "jan"]);
  expect(query({ posted: "2026-02-02.." })).toEqual(["mar"]);
  expect(query({ posted: "..2026-01-15" })).toEqual(["jan"]);
});

test("saved: a range of days, both included", () => {
  expect(query({ saved: "2026-03-01..2026-03-31" })).toEqual(["mar", "jan"]);
  expect(query({ saved: "..2026-02-20" })).toEqual(["feb"]);
});

test("media: an attachment of any of the types", () => {
  expect(query({ media: ["video"] })).toEqual(["jan"]);
  expect(query({ media: ["image", "video"] })).toEqual(["feb", "jan"]);
});

test("authorHas: the author contains it, any case, the name or the handle, wildcards literal", () => {
  expect(query({ authorHas: "somer" })).toEqual(["jan"]);
  expect(query({ authorHas: "HOPPER" })).toEqual(["feb"]);
  expect(query({ authorHas: "0%_" })).toEqual(["mar"]);
  expect(query({ authorHas: "%" })).toEqual(["mar"]);
});

test("notScope: in none of the scopes", () => {
  expect(query({ notScope: ["x/Likes"] })).toEqual(["mar", "feb"]);
  expect(query({ notScope: ["x"] })).toEqual([]);
});

test("notTag: carries none of the tags", () => {
  expect(query({ notTag: ["ai"] })).toEqual(["mar", "feb"]);
  expect(query({ notTag: ["ai", "ui"] })).toEqual(["mar"]);
});

test("facets count per plugin with its collections, and per tag", () => {
  const save = (plugin: string, externalId: string, collections: string[], tags: string[]) =>
    store.saveBookmark(bookmark(`f-facets-${plugin}`, externalId, "2026-01-01", { plugin, collections, tags }));
  save("f-p1", "1", ["Likes", "Bookmarks"], ["f-ui"]);
  save("f-p1", "2", ["Likes"], ["f-ui", "f-ai"]);
  save("f-p2", "1", ["Likes"], []);
  const facets = store.facets();
  expect(facets.plugins.filter((p) => p.id.startsWith("f-p"))).toEqual([
    { id: "f-p1", count: 2, collections: [{ name: "Likes", count: 2 }, { name: "Bookmarks", count: 1 }] },
    { id: "f-p2", count: 1, collections: [{ name: "Likes", count: 1 }] },
  ]);
  expect(facets.tags.filter((t) => t.name.startsWith("f-"))).toEqual([
    { name: "f-ui", count: 2 },
    { name: "f-ai", count: 1 },
  ]);
});

test("Downloaded holds the posts whose video is saved, in facets and in a scope or collection query", () => {
  const video = (path?: string) => [{ type: "image" as const, url: "i", path: "x/i.jpg" }, { type: "video" as const, url: "v", path }];
  store.saveBookmark(bookmark("f-dl", "1", "2026-01-01", { plugin: "f-dl", attachments: video("f-dl/v.mp4") }));
  store.saveBookmark(bookmark("f-dl", "2", "2026-01-01", { plugin: "f-dl", attachments: video(), collections: ["Likes"] }));
  expect(store.facets().plugins.find((p) => p.id === "f-dl")?.collections).toEqual([{ name: "Downloaded", count: 1 }, { name: "Likes", count: 1 }]);
  expect(store.bookmarks({ scope: ["f-dl/Downloaded"] }).map((b) => b.id)).toEqual(["f-dl:1"]);
  expect(store.bookmarks({ collection: "Downloaded", plugin: "f-dl" }).map((b) => b.id)).toEqual(["f-dl:1"]);
});

test("a bookmark saved without collections or tags reads them as []", () => {
  const { collections, tags, ...v1 } = bookmark("f-v1", "1", "2026-01-01");
  store.saveBookmark(v1 as Bookmark);
  for (const b of [store.bookmark(v1.id), ...store.bookmarks({ accountId: "f-v1" })]) {
    expect(b).toMatchObject({ collections: [], tags: [] });
  }
});

test("deleteAccount removes its bookmarks", () => {
  const id = "f-delete";
  store.saveAccount(account(id));
  store.saveBookmark(bookmark(id, "1", "2026-01-01"));
  store.deleteAccount(id);
  expect(store.account(id)).toBeUndefined();
  expect(store.bookmarks({ accountId: id })).toEqual([]);
});

test("updateAccount merges, drops undefined keys, rejects unknown ids", () => {
  const id = "f-update";
  store.saveAccount({ ...account(id), lastError: "boom" });
  const updated = store.updateAccount(id, { status: "paused", lastError: undefined });
  expect(updated).toEqual({ id, plugin: "x", profile: id, status: "paused", enabled: true });
  expect(store.account(id)).toEqual(updated);
  expect("lastError" in store.account(id)!).toBe(false);
  expect(() => store.updateAccount("f-nobody", { status: "idle" })).toThrow();
});

test("writes emit events until unsubscribed", () => {
  const events: AppEvent[] = [];
  const unsubscribe = subscribe((e) => events.push(e));
  const a = account("f-events");
  store.saveAccount(a);
  store.saveBookmark(bookmark(a.id, "1", "2026-01-01"));
  store.deleteAccount(a.id);
  unsubscribe();
  store.saveAccount(a);
  expect(events).toEqual([
    { type: "account", account: a },
    { type: "bookmark", id: "f-events:1", accountId: a.id },
    { type: "account.deleted", id: a.id },
  ]);
});

test("html escapes text but passes nested html through", () => {
  const items = ["a", "b"].map((s) => html`<li>${s}</li>`);
  expect(html`<p>${"<script>x</script>"}</p><ul>${items}</ul>${html`<b>ok</b>`}`.value).toBe(
    "<p>&lt;script&gt;x&lt;/script&gt;</p><ul><li>a</li><li>b</li></ul><b>ok</b>",
  );
});

test("loadPlugin picks up an edited plugin without a restart", async () => {
  const file = pluginFile("f-hot");
  const write = (name: string) => writeFileSync(file, `export default { id: "f-hot", name: "${name}" };`);
  write("before");
  expect((await loadPlugin("f-hot")).name).toBe("before");
  write("after");
  expect((await loadPlugin("f-hot")).name).toBe("after");
});

test("pluginFile rejects path traversal", () => {
  expect(() => pluginFile("../x")).toThrow();
  expect(() => pluginFile("X")).toThrow();
});
