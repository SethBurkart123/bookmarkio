import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import type { Account, AppEvent, Bookmark } from "../src/contracts";
import { html } from "../src/contracts";
import { loadPlugin, pluginFile } from "../src/plugins";
import { store, subscribe } from "../src/store";

const account = (id: string): Account => ({ id, plugin: "x", status: "idle" });
const bookmark = (accountId: string, externalId: string, savedAt: string): Bookmark => ({
  id: `${accountId}:${externalId}`,
  accountId,
  externalId,
  plugin: "x",
  url: `https://x.com/${externalId}`,
  text: `post ${externalId}`,
  savedAt,
  attachments: [],
  meta: { n: 1 },
});

test("accounts and bookmarks round trip", () => {
  const a = { ...account("f-roundtrip"), lastError: "boom" };
  const b = bookmark(a.id, "1", "2026-01-01T00:00:00Z");
  store.saveAccount(a);
  store.saveBookmark(b);
  expect(store.account(a.id)).toEqual(a);
  expect(store.has(b.id)).toBe(true);
  expect(store.bookmarks({ accountId: a.id })).toEqual([b]);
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
  expect(updated).toEqual({ id, plugin: "x", status: "paused" });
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
