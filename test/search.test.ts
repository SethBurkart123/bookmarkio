import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import type { Bookmark } from "../src/contracts";
import { paths } from "../src/paths";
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

const index = createSearchIndex([]); // similarity floors depend on the corpus
const timed = async <T>(fn: () => Promise<T>) => {
  const t = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t };
};

test("semantic queries rank the matching bookmark first", async () => {
  const load = await timed(() => index.upsert(docs[0]!));
  console.log(`cold model load + first embedding: ${load.ms.toFixed(0)}ms`);
  const all = await timed(() => Promise.all(docs.map((d) => index.upsert(d))));
  console.log(`embedded ${docs.length - 1} docs: ${(((docs.length - 1) / all.ms) * 1000).toFixed(0)}/s`);

  expect((await index.search("italian recipe"))[0]).toBe("search:carbonara");
  expect((await index.search("how do I keep houseplants alive"))[0]).toBe("search:ferns");
  expect(await index.search("   ")).toEqual([]);
}, 120_000);

test("a post on the topic outranks one that only shares the query's letters", async () => {
  // "ui" is inside "build", which once made the first-principles post the top result.
  expect((await index.search("UI design principles"))[0]).toBe("search:interfaces");
});

test("a phrase from a post ranks that post first", async () => {
  expect((await index.search("negative splits"))[0]).toBe("search:marathon");
});

test("only relevant bookmarks come back, and none for a made-up query", async () => {
  const results = await index.search("italian recipe");
  expect(results).toContain("search:carbonara");
  expect(results).not.toContain("search:tax");
  expect(await index.search("qzxv plorth")).toEqual([]);
});

test("in a small library, a query sharing no word with a post still finds it", async () => {
  expect((await index.search("AI image segmentation"))[0]).toBe("search:segment");
});

test("an exact handle ranks its bookmark first", async () => {
  expect((await index.search("zxqv_dev"))[0]).toBe("search:handle");
});

test("re-upserting unchanged bookmarks does no embedding", async () => {
  const { ms } = await timed(() => Promise.all(docs.map((d) => index.upsert(d))));
  expect(ms).toBeLessThan(20);
});

test("a restarted index returns the same ranking without re-embedding", async () => {
  const before = await index.search("italian recipe");
  const restarted = createSearchIndex();
  // Its model is not even loaded yet, so any embedding would take far longer than this.
  const { ms } = await timed(() => Promise.all(docs.map((d) => restarted.upsert(d))));
  expect(ms).toBeLessThan(20);
  const warm = await timed(() => restarted.search("italian recipe"));
  console.log(`warm model load + query: ${warm.ms.toFixed(0)}ms`);
  expect(warm.value).toEqual(before);
}, 60_000);

test("remove takes a bookmark out of results", async () => {
  await index.remove("search:chess");
  expect(await index.search("Sicilian Najdorf")).not.toContain("search:chess");
});

test("a 50,000-character text upserts and is searchable", async () => {
  const long = bookmark("long", "lorem ipsum dolor sit amet ".repeat(1900) + "flibbertigibbet");
  expect(long.text.length).toBeGreaterThan(50_000);
  await index.upsert(long);
  expect((await index.search("flibbertigibbet"))[0]).toBe("search:long");
}, 60_000);

test("a query mid-backlog returns quickly", async () => {
  const topics = ["cooking", "gardening", "programming", "running", "finance", "astronomy", "music", "travel"];
  const backlog = Array.from({ length: 400 }, (_, i) =>
    bookmark(`bulk${i}`, `Note ${i} about ${topics[i % topics.length]}: a short saved post with a few thoughts and a link.`),
  );
  const t = performance.now();
  const done = Promise.all(backlog.map((d) => index.upsert(d)));
  await Bun.sleep(500);
  const query = await timed(() => index.search("italian recipe"));
  console.log(`query mid-backlog: ${query.ms.toFixed(0)}ms`);
  expect(query.ms).toBeLessThan(1000);
  await done;
  console.log(`backlog: ${((backlog.length / (performance.now() - t)) * 1000).toFixed(0)} embeddings/s`);
  const search = await timed(() => index.search("weekend gardening"));
  console.log(`search over ${backlog.length + docs.length} vectors: ${search.ms.toFixed(0)}ms`);
}, 120_000);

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

test("an index opened with the library's ids drops entries for bookmarks that are gone", () => {
  createSearchIndex([docs[0]!.id]);
  expect(new Database(paths.searchDb).query("SELECT id FROM docs").all()).toEqual([{ id: docs[0]!.id }]);
});
