// The search core alone: fake engines and a fake reranker, written as plugin files the way a user's would be.
import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addSource, install, removeSource, uninstall } from "../src/sources";
import type { AppEvent, Bookmark, SearchContext, SettingField, Settings } from "../src/contracts";
import { loadPlugin, loadPlugins, pluginFile, saveSettings, settingsOf } from "../src/plugins";
import { createSearchIndex, track } from "../src/search";
import { store, subscribe } from "../src/store";

const FIELDS: SettingField[] = [
  { key: "mode", label: "Mode", type: "select", default: "fast", options: [{ value: "fast", label: "Fast" }, { value: "deep", label: "Deep" }] },
];

// What each engine answers, and every batch it was fed with the context it came in.
const answers: Record<string, string[] | Error> = {};
const fed: Record<string, { ids: string[]; ctx: SearchContext }[]> = { "core-a": [], "core-b": [] };
let gate: Promise<void> | undefined; // an index call waits on it
(globalThis as any).searchCoreFakes = {
  async index(engine: string, bookmarks: Bookmark[], ctx: SearchContext) {
    fed[engine]!.push({ ids: bookmarks.map((b) => b.id), ctx });
    if (engine === "core-a") await gate;
  },
  async query(engine: string) {
    const answer = answers[engine]!;
    if (answer instanceof Error) throw answer;
    return answer.map((id) => ({ id: `core:${id}`, moments: id === "y" ? (engine === "core-b" ? [{ start: 8, end: 12 }, { start: 0, end: 2 }] : [{ start: 10, end: 13 }]) : undefined }));
  },
};

const engine = (id: string) => `export const engine = { id: "${id}", name: "${id}", settings: ${JSON.stringify(FIELDS)},
  index: (bookmarks, ctx) => globalThis.searchCoreFakes.index("${id}", bookmarks, ctx),
  remove: async () => {},
  query: () => globalThis.searchCoreFakes.query("${id}") };`;
const files = [pluginFile("core-a"), pluginFile("core-b")];
await Bun.write(files[0]!, engine("core-a"));
await Bun.write(files[1]!, `${engine("core-b")}
export const reranker = { id: "core-reverse", name: "Reverse", rerank: async (query, candidates) => [{id:"core:alien"}, ...candidates.map(b => ({id:b.id})).reverse()] };`);

const bookmark = (externalId: string, n = 0): Bookmark => ({
  id: `core:${externalId}`, accountId: "core", plugin: "test", externalId, url: `https://example.com/${externalId}`, text: externalId,
  savedAt: new Date(Date.UTC(2026, 0, 1) - n * 1000).toISOString(), attachments: [], meta: {}, collections: [], tags: [],
});
const ids = (...externalIds: string[]) => externalIds.map((id) => `core:${id}`);

const index = createSearchIndex();
const events: AppEvent[] = [];
const unsubscribe = subscribe((e) => void events.push(e));
const engineState = async (id: string) => (await index.state()).engines.find((e) => e.id === id)!;

async function until(ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400 && !(await ok()); i++) await Bun.sleep(5);
  expect(await ok()).toBe(true);
}

afterAll(() => {
  unsubscribe();
  store.setSetting("search", { engines: ["keyword"] }); // the store is shared with the other test files
  store.deleteAccount("core");
  for (const file of files) rmSync(file);
});

test("a plugin file with only an engine loads as one, is no platform, and is off until enabled", async () => {
  const state = await index.state();
  expect(state.engines[0]).toMatchObject({ id: "keyword", name: "Keyword", enabled: true });
  expect(state.engines.find((e) => e.id === "core-a")).toEqual({ id: "core-a", name: "core-a", settings: FIELDS, values: { mode: "fast" }, weight: 1, enabled: false });
  expect(state.rerankers).toContainEqual({ id: "core-reverse", name: "Reverse", values: {} });
  expect(state.reranker).toBeUndefined();
  await expect(loadPlugin("core-a")).rejects.toThrow("no platform");
  expect((await loadPlugins()).map((p) => p.id)).not.toContain("core-a");
});

test("a saved Text and Images selection migrates without starting a model", async () => {
  store.setSetting("search", { engines: ["core-a", "text", "images"] });
  const state = await createSearchIndex().state();
  expect(state.engines.filter(e => e.enabled).map(e => e.id)).toEqual(["core-a", "keyword"]);
});

test("several engines fuse by reciprocal rank; one that throws is left out, logged once and shown as its error", async () => {
  await expect(index.set({ engines: ["core-a", "nope"] })).rejects.toThrow("Unknown search engine: nope");
  const state = await index.set({ engines: ["core-a", "core-b"] });
  expect(state.engines.map((e) => [e.id, e.enabled]).slice(0, 3)).toEqual([["core-a", true], ["core-b", true], ["keyword", false]]);

  answers["core-a"] = ["x", "y", "z"];
  answers["core-b"] = ["y", "w"];
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("y", "x", "w", "z")); // y: 1/62 + 1/61; x: 1/61; w: 1/62; z: 1/63
  expect((await index.search("q", 2)).map(h => h.id)).toEqual(ids("y", "x"));
  answers["core-a"] = ["x"];
  answers["core-b"] = ["w"];
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("x", "w")); // a tie goes to the earlier engine

  await index.set({ weights: { "core-b": 2 } });
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("w", "x"));
  await index.set({ weights: { "core-b": 0 } });
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("x"));
  await expect(index.set({ weights: { "core-b": 11 } })).rejects.toThrow("Invalid weight");
  await index.set({ weights: { "core-b": 1 } });

  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    answers["core-a"] = new Error("model unavailable");
    answers["core-b"] = ["w", "y"];
    expect((await index.search("q")).map(h => h.id)).toEqual(ids("w", "y"));
    expect((await index.search("q")).map(h => h.id)).toEqual(ids("w", "y"));
    expect(errors).toHaveBeenCalledTimes(1);
    expect((await engineState("core-a")).error).toContain("model unavailable");
    answers["core-a"] = [];
    await index.search("q");
    expect((await engineState("core-a")).error).toBeUndefined();
  } finally {
    errors.mockRestore();
  }
});

test("one enabled engine's order is returned untouched", async () => {
  await index.set({ engines: ["core-a"] });
  answers["core-a"] = ["z", "x", "x", "y"];
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("z", "x", "y"));
});

test("the enabled reranker reorders the stored top matches; the rest follow in their order", async () => {
  for (const id of ["x", "y", "z"]) store.saveBookmark(bookmark(id));
  await expect(index.set({ reranker: "nope" })).rejects.toThrow("Unknown reranker: nope");
  expect((await index.set({ engines: ["core-a", "core-b"], reranker: "core-reverse" })).reranker).toBe("core-reverse");
  answers["core-a"] = ["x", "y", "z"];
  answers["core-b"] = ["y", "w"];
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("z", "x", "y", "w")); // fused y x w z; w is not stored, so the reranker never sees it
  expect((await index.search("q")).find(h => h.id === "core:y")?.moments).toEqual([{ start: 8, end: 13 }, { start: 0, end: 2 }]);
  expect((await index.set({ reranker: null })).reranker).toBeUndefined();
  expect((await index.search("q")).map(h => h.id)).toEqual(ids("y", "x", "w", "z"));
});

test("enabling an engine feeds it the library behind single upserts; cancel stops the feed and reindex resumes it", async () => {
  await index.set({ engines: ["core-b"] });
  for (let n = 0; n < 150; n++) store.saveBookmark(bookmark(`n${n}`, n + 1));
  const total = store.count();
  const batches = fed["core-a"]!;
  batches.length = 0;
  events.length = 0;

  const first = Promise.withResolvers<void>();
  gate = first.promise;
  const state = await index.set({ engines: ["core-b", "core-a"] });
  expect(state.engines.find((e) => e.id === "core-a")!.progress).toEqual({ done: 0, total });
  await until(() => batches.length === 1);
  expect(batches[0]!.ids).toHaveLength(64);
  expect(batches[0]!.ctx.settings).toEqual({ mode: "fast" });
  expect(batches[0]!.ctx.dir.endsWith("/search/core-a") && existsSync(batches[0]!.ctx.dir)).toBe(true);

  // A single upsert of a bookmark deep in the backlog is the next batch.
  const edited = { ...bookmark("n149", 150), note: "edited" };
  const upserted = index.upsert(edited);
  const second = Promise.withResolvers<void>();
  gate = second.promise;
  first.resolve();
  await until(() => batches.length === 2);
  expect(batches[1]!.ids).toEqual([edited.id]);

  index.cancel("core-a");
  expect(batches[1]!.ctx.signal.aborted).toBe(true);
  gate = undefined;
  await upserted; // cancellation releases the runner even while the engine ignores its signal
  second.resolve();
  await until(async () => !(await engineState("core-a")).progress);
  expect(batches).toHaveLength(2);

  await index.reindex("core-a");
  await until(async () => !(await engineState("core-a")).progress);
  expect(batches.at(-1)!.ctx.signal.aborted).toBe(false);
  expect(new Set(batches.slice(2).flatMap((b) => b.ids)).size).toBe(total);
  const last = events.findLast((e) => e.type === "search");
  expect(last?.type === "search" && last.search.engines.find((e) => e.id === "core-a")).toMatchObject({ enabled: true });
  expect(last?.type === "search" && last.search.engines.some((e) => e.progress)).toBe(false);
});

test("settings: defaults until saved, and a save is checked against the declaration", () => {
  const thing = { id: "core-settings", settings: FIELDS };
  expect(settingsOf(thing)).toEqual({ mode: "fast" });
  expect(saveSettings(thing, { mode: "deep" })).toEqual({ mode: "deep" });
  const bad: Settings[] = [{ nope: 1 }, { mode: "slow" }, { mode: 1 }];
  for (const values of bad) expect(() => saveSettings(thing, values)).toThrow();
  expect(settingsOf(thing)).toEqual({ mode: "deep" });
  expect(settingsOf({ ...thing, settings: [{ key: "mode", label: "Mode", type: "select", default: "fast", options: [{ value: "fast", label: "Fast" }] }] })).toEqual({ mode: "fast" });
});

test("the catalogue's fuzzy plugin installs from Git and finds a typo without restarting", async () => {
  const repo = mkdtempSync(join(tmpdir(), "fuzzy-repo-"));
  const url = `file://${repo}`;
  try {
    mkdirSync(join(repo, "plugins"));
    for (const name of ["plugins.json", "fuzzy.ts"]) {
      await Bun.write(join(repo, "plugins", name), Bun.file(join(import.meta.dir, "../plugins", name)));
    }
    await Bun.$`git -C ${repo} init -q`;
    await Bun.$`git -C ${repo} add plugins`;
    await Bun.$`git -C ${repo} -c user.name=Test -c user.email=test@example.com commit -qm fuzzy`;
    expect((await addSource(url)).plugins).toMatchObject([{ id: "fuzzy", kind: "search", state: "available" }]);
    install(url, "fuzzy");
    expect(await engineState("fuzzy")).toMatchObject({ enabled: false, weight: 1 });
    await index.set({ engines: ["fuzzy"] });
    const doc = bookmark("banana");
    await index.upsert(doc);
    expect(await index.search("bannaa")).toMatchObject([{ id: doc.id }]);
    await index.remove(doc.id);
    expect(await index.search("bannaa")).toEqual([]);
  } finally {
    await index.set({ engines: [] });
    uninstall("fuzzy");
    removeSource(url);
    rmSync(repo, { recursive: true });
  }
});

test("track gives seconds left at the last 30s of pace, once there are 5s of it", () => {
  const pace: [number, number][] = [];
  expect(track(pace, 0, 100, 0)).toBeUndefined();
  expect(track(pace, 10, 100, 4_000)).toBeUndefined(); // under 5s
  expect(track(pace, 20, 100, 10_000)).toBe(40); // 2/s, 80 left
  track(pace, 30, 100, 20_000);
  expect(track(pace, 80, 100, 40_000)).toBe(10); // the first sample left the window; 70 done since the 4s one, in 36s, 20 left
});
