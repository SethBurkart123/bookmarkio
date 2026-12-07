import { expect, test } from "bun:test";
import type { Bookmark, SearchContext } from "../src/contracts";
import { reranker } from "../src/search/rerank";

const bookmark = (externalId: string, text: string, extra: Partial<Bookmark> = {}): Bookmark => ({
  id: `rerank:${externalId}`,
  accountId: "rerank",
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
  bookmark("mars", "Perseverance found organic molecules in an ancient Martian lake bed."),
  bookmark("kyoto", "Maple leaves at Eikando, go before 8am to beat the crowds.", { title: "Kyoto in November" }),
];

const ctx: SearchContext = {
  dir: "",
  settings: Object.fromEntries(reranker.settings!.map((f) => [f.key, f.default])),
  log() {},
  signal: new AbortController().signal,
  mediaFile: () => undefined,
};

// The first run downloads the model.
test("the relevant bookmark comes first", async () => {
  expect((await reranker.rerank("how do I keep my houseplants alive", docs, ctx))[0]!.id).toBe("rerank:ferns");
  expect((await reranker.rerank("when to see autumn colours in Japan's old capital", docs, ctx))[0]!.id).toBe("rerank:kyoto");

  // 30 short, 15 medium and 5 long posts, as a result page would hold.
  const sizes = [...Array(30).fill(150), ...Array(15).fill(600), ...Array(5).fill(3000)];
  const page = sizes.map((chars, i) => bookmark(String(i), (docs[i % docs.length]!.text + " ").repeat(40).slice(0, chars)));
  const start = performance.now();
  expect(await reranker.rerank("training for a long race", page, ctx)).toHaveLength(50);
  console.log(`rerank: 50 candidates in ${Math.round(performance.now() - start)} ms`);
}, 300_000);
