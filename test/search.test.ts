import { afterAll, expect, spyOn, test } from "bun:test";
import type { Bookmark } from "../src/contracts";
import { store } from "../src/store";
import { createSearchIndex } from "../src/search";

const bookmark = (externalId: string, text: string, extra: Partial<Bookmark> = {}): Bookmark => ({
  id: `search:${externalId}`,
  accountId: "search",
  plugin: "test",
  externalId,
  url: `https://example.com/${externalId}`,
  text,
  savedAt: "2026-01-01T00:00:00Z",
  attachments: [],
  meta: {},
  collections: [],
  tags: [],
  ...extra,
});

const docs = [
  bookmark("carbonara", "Spaghetti carbonara: guanciale, egg yolks, pecorino and black pepper. No cream, ever."),
  bookmark("ferns", "My ferns stopped drooping once I watered them twice a week and moved them out of direct sun."),
  bookmark("rust", "Rust's borrow checker finally clicked for me after writing a linked list by hand."),
  bookmark("marathon", "Week 12 of marathon training: 32km long run, negative splits, feeling strong."),
  bookmark("tax", "Reminder: quarterly estimated payments are due on the 15th, keep receipts for deductions."),
  bookmark("mars", "Perseverance found organic molecules in an ancient Martian lake bed."),
  bookmark("guitar", "Practicing barre chords every morning for ten minutes fixed my F major."),
  bookmark("sleep", "Blue light late at night pushed my melatonin onset back by two hours."),
  bookmark("handle", "Shipped a tiny CLI that renames photos by EXIF date.", { author: "@zxqv_dev" }),
  bookmark("chess", "The Sicilian Najdorf is still the sharpest reply to 1.e4 at top level."),
  bookmark("kyoto", "Kyoto in November: maple leaves at Eikando, go before 8am to beat the crowds.", { title: "Japan trip notes" }),
  bookmark("css", "Container queries let a card change layout based on its own width, not the viewport."),
  bookmark("principles", "Build from first principles: question every requirement, delete parts, then design the simplest thing."),
  bookmark("interfaces", "Good interfaces: consistent spacing, strong contrast and a clear visual hierarchy."),
  bookmark("easy", "Easy runs build the aerobic base, so keep most of your weekly mileage slow."),
  bookmark("segment", "A neural network that cuts out every object in a photograph, pixel by pixel."),
];

const index = createSearchIndex([]);
const timed = async <T>(fn: () => Promise<T>) => {
  const t = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t };
};

afterAll(() => store.setSetting("search", { engines: ["keyword"] }));
const search = async (q: string) => (await index.search(q)).map(h => h.id);

test("Keyword finds phrases and handles offline, and replaces edited text", async () => {
  await index.set({ engines: ["keyword"] });
  await Promise.all(docs.map(b => index.upsert(b)));
  expect(await search("negative splits")).toEqual(["search:marathon"]);
  expect(await search("splits, marathon!")).toEqual(["search:marathon"]);
  expect(await search('"splits marathon"')).toEqual([]);
  expect(await search('training "negative splits"')).toEqual(["search:marathon"]);
  const clip = bookmark("clip", "Talk", { transcript: [
    { start: 2, text: "Opening remarks" }, { start: 45, text: "Tuning a banjo" }, { start: 52, text: "Credits" },
  ] });
  await index.upsert(clip);
  expect((await index.search("banjo tuning"))[0]).toEqual({ id: clip.id, moments: [{ start: 45, end: 52 }] });
  await index.upsert({ ...clip, transcript: [] });
  expect(await search("banjo")).toEqual([]);
  expect(await search("zxqv_dev")).toEqual(["search:handle"]);
  expect(await search("italian recipe")).toEqual([]);
  await index.upsert({ ...docs[3]!, text: "other" });
  expect(await search("negative splits")).toEqual([]);
});

test("semantic queries rank the matching bookmark first", async () => {
  store.setSetting("search", { engines: ["semantic"] }); // this corpus is fed explicitly below
  const load = await timed(() => index.upsert(docs[0]!));
  console.log(`cold model load + first embedding: ${load.ms.toFixed(0)}ms`);
  const all = await timed(() => Promise.all(docs.map((d) => index.upsert(d))));
  console.log(`embedded ${docs.length - 1} docs: ${(((docs.length - 1) / all.ms) * 1000).toFixed(0)}/s`);

  expect((await search("italian recipe"))[0]).toBe("search:carbonara");
  expect((await search("how do I keep houseplants alive"))[0]).toBe("search:ferns");
  expect(await search("   ")).toEqual([]);
}, 120_000);

test("a post on the topic outranks one that only shares the query's letters", async () => {
  // "ui" is inside "build", which once made the first-principles post the top result.
  expect((await search("UI design principles"))[0]).toBe("search:interfaces");
});

test("only relevant bookmarks come back, and none for a made-up query", async () => {
  const results = await search("italian recipe");
  expect(results).toContain("search:carbonara");
  expect(results).not.toContain("search:tax");
  expect(await search("qzxv plorth")).toEqual([]);
});

test("in a small library, a query sharing no word with a post still finds it", async () => {
  expect((await search("AI image segmentation"))[0]).toBe("search:segment");
});

test("re-upserting unchanged bookmarks does no embedding", async () => {
  const { ms } = await timed(() => Promise.all(docs.map((d) => index.upsert(d))));
  expect(ms).toBeLessThan(20);
});

test("a restarted index returns the same ranking without re-embedding", async () => {
  const before = await search("italian recipe");
  const restarted = createSearchIndex();
  // Its model is not even loaded yet, so any embedding would take far longer than this.
  const { ms } = await timed(() => Promise.all(docs.map((d) => restarted.upsert(d))));
  expect(ms).toBeLessThan(20);
  const warm = await timed(() => restarted.search("italian recipe"));
  console.log(`warm model load + query: ${warm.ms.toFixed(0)}ms`);
  expect(warm.value.map(h => h.id)).toEqual(before);
}, 60_000);

test("remove takes a bookmark out of results", async () => {
  await index.remove("search:chess");
  expect(await search("Sicilian Najdorf")).not.toContain("search:chess");
});

test("a failing model never rejects an upsert, logs once, and the next upsert retries", async () => {
  const RealWorker = globalThis.Worker;
  let posts = 0;
  globalThis.Worker = class {
    onmessage?: (e: { data: { error: string } }) => void;
    postMessage() {
      posts++;
      queueMicrotask(() => this.onmessage!({ data: { error: "model unavailable" } }));
    }
  } as any;
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const broken = createSearchIndex();
    const quokka = bookmark("offline-a", "quokka");
    await Promise.all([broken.upsert(quokka), broken.upsert(bookmark("offline-b", "wombat"))]);
    const before = posts;
    await broken.upsert(quokka);
    expect(posts).toBe(before + 1);
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    globalThis.Worker = RealWorker;
    errors.mockRestore();
  }
});
