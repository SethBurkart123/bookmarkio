import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Bookmark } from "../src/contracts";
import { buildCapture, markPure } from "../src/capture/build";
import { fileRecords } from "../src/capture";
import { pluginFile } from "../src/plugins";
import { store } from "../src/store";

const deps = { media: { save: async () => {} }, index: { upsert: async () => {} } } as any;

await Bun.write(
  pluginFile("pinly"),
  `import { definePlugin } from "bookmarkio";
   import { defineCapture } from "bookmarkio/capture";
   export const capture = defineCapture({
     matches: ["https://pinly.example/*"],
     feeds: [{ id: "saved", name: "Saved" }],
     responses: [{ id: "saved", path: "^/v1/saved$" }],
     setup(cap) { cap.onResponse("saved", (res) => cap.log(res.text())); },
   });
   export default definePlugin({ id: "pinly", name: "Pinly", loginUrl: "https://pinly.example/login", render: () => "",
     feeds: () => capture.feeds, async *sync() {} });`,
);

let n = 0;
const record = (patch: Record<string, unknown>) => ({ id: `rec-${++n}-${crypto.randomUUID()}`, plugin: "pinly", at: new Date().toISOString(), ...patch });
const post = (id: string, extra: Partial<Bookmark> = {}) => ({ externalId: id, url: `https://pinly.example/p/${id}`, text: `post ${id}`, ...extra });

test("markPure marks every define*Plugin call, generic or not", () => {
  expect(markPure("export default definePlugin<Meta>({ id })")).toBe("export default /* @__PURE__ */ definePlugin<Meta>({ id })");
  expect(markPure("const p = defineBrowserPlugin(x); sdk.definePlugin(y)")).toBe("const p = /* @__PURE__ */ defineBrowserPlugin(x); sdk.definePlugin(y)");
});

test("the X capture bundle leaves sync and render code behind and starts in a browser", async () => {
  const code = await buildCapture(resolve(import.meta.dir, "../plugins/x.ts"), "test");
  expect(code.length).toBeLessThan(64 * 1024);
  for (const serverOnly of ["waitForTimeout", "readPageScripts", "TweetDetail", "renderLinkBookmark"]) expect(code).not.toContain(serverOnly);
  let started: any;
  (globalThis as any).__bookmarkioCapture = { start: (spec: unknown) => (started = spec) };
  new Function(code)();
  expect(started.responses.map((r: { id: string }) => r.id)).toEqual(["mutation", "bookmarks", "likes", "graphql"]);
  expect(typeof started.setup).toBe("function");
});

test("a save before anyone signed in waits; the first identity makes a capture-only account", async () => {
  const [waiting] = await fileRecords(deps, [record({ kind: "save", feed: "saved", item: post("1") })]);
  expect(waiting).toMatchObject({ ok: false, retry: true });

  const [identified] = await fileRecords(deps, [record({ kind: "identify", who: { handle: "@ana", name: "Ana" } })]);
  expect(identified!.ok).toBe(true);
  const account = store.accounts().find((a) => a.plugin === "pinly")!;
  expect(account).toMatchObject({ capture: "only", identity: { handle: "@ana", name: "Ana" }, enabled: true });

  // With one account, a save that names nobody files under it.
  const [saved] = await fileRecords(deps, [record({ kind: "save", feed: "saved", item: post("1") })]);
  expect(saved).toMatchObject({ ok: true, bookmark: `${account.id}:1` });
  expect(store.bookmark(`${account.id}:1`)!.collections).toEqual(["Saved"]);
});

test("a stub saved by id fills in when the full post arrives, and a replayed record is not filed twice", async () => {
  const who = { handle: "@ana" };
  const stub = record({ kind: "save", feed: "saved", who, item: post("2", { text: "", partial: true, meta: { captureStub: true } }) });
  await fileRecords(deps, [stub]);
  const id = `${store.accounts().find((a) => a.plugin === "pinly")!.id}:2`;
  expect(store.bookmark(id)!.text).toBe("");
  await fileRecords(deps, [record({ kind: "save", feed: "saved", who, item: post("2", { title: "Full" }) })]);
  expect(store.bookmark(id)).toMatchObject({ text: "post 2", title: "Full" });
  expect(store.bookmark(id)!.partial).toBeUndefined();

  const again = await fileRecords(deps, [stub]);
  expect(again[0]!.ok).toBe(true);
  expect(store.bookmark(id)!.text).toBe("post 2");
});

test("unsaving takes the bookmark out of that feed and keeps it", async () => {
  const who = { handle: "@ana" };
  await fileRecords(deps, [record({ kind: "save", feed: "saved", who, item: post("3") })]);
  const id = `${store.accounts().find((a) => a.plugin === "pinly")!.id}:3`;
  await fileRecords(deps, [record({ kind: "unsave", feed: "saved", who, externalId: "3" })]);
  const kept = store.bookmark(id)!;
  expect(kept.collections).toEqual([]);
  expect(store.memberships(id).some((m) => m.collection === "Saved")).toBe(false);

  // Saved again by id only: it rejoins the feed and keeps what it had.
  await fileRecords(deps, [record({ kind: "save", feed: "saved", who, item: post("3", { text: "", partial: true, meta: { captureStub: true } }) })]);
  expect(store.bookmark(id)!.text).toBe("post 3");
  expect(store.bookmark(id)!.collections).toEqual(["Saved"]);
});

test("a second handle gets its own account; bad records are refused without retry", async () => {
  await fileRecords(deps, [record({ kind: "save", feed: "saved", who: { handle: "@ana" }, item: post("4a") })]);
  await fileRecords(deps, [record({ kind: "save", feed: "saved", who: { handle: "@bo" }, item: post("4") })]);
  const accounts = store.accounts().filter((a) => a.plugin === "pinly");
  expect(accounts.map((a) => a.identity?.handle).sort()).toEqual(["@ana", "@bo"]);

  const results = await fileRecords(deps, [
    record({ kind: "save", feed: "nope", who: { handle: "@ana" }, item: post("5") }),
    record({ kind: "save", plugin: "x-unknown", feed: "saved", item: post("6") }),
    { id: "short", kind: "save" },
  ]);
  expect(results.map((r) => r.ok)).toEqual([false, false, false]);
  expect(results.every((r) => !r.ok && !r.retry)).toBe(true);
});
