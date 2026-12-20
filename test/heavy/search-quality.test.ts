// The real models: does semantic search and the reranker put the right bookmark first?
// Run when changing a model or how text reaches it. The first run downloads the models.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { Bookmark, SearchContext } from "../../src/contracts";
import { createSearchIndex } from "../../src/search";
import { DEFAULT_SPEC } from "../../src/search/embedding-model";
import { reranker } from "../../src/search/rerank";
import { createSemantic } from "../../src/search/semantic";
import { store } from "../../src/store";

setDefaultTimeout(300_000);

const bookmark = (externalId: string, text: string, extra: Partial<Bookmark> = {}): Bookmark => ({
  id: `quality:${externalId}`, accountId: "quality", plugin: "test", externalId, url: `https://example.com/${externalId}`, text,
  savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [], ...extra,
});
const docs = [
  bookmark("carbonara", "Spaghetti carbonara: guanciale, egg yolks, pecorino and black pepper. No cream, ever."),
  bookmark("ferns", "My ferns stopped drooping once I watered them twice a week and moved them out of direct sun."),
  bookmark("rust", "Rust's borrow checker finally clicked for me after writing a linked list by hand."),
  bookmark("marathon", "Week 12 of marathon training: 32km long run, negative splits, feeling strong."),
  bookmark("tax", "Reminder: quarterly estimated payments are due on the 15th, keep receipts for deductions."),
  bookmark("mars", "Perseverance found organic molecules in an ancient Martian lake bed."),
  bookmark("kyoto", "Maple leaves at Eikando, go before 8am to beat the crowds.", { title: "Kyoto in November" }),
  bookmark("principles", "Build from first principles: question every requirement, delete parts, then design the simplest thing."),
  bookmark("interfaces", "Good interfaces: consistent spacing, strong contrast and a clear visual hierarchy."),
  bookmark("segment", "A neural network that cuts out every object in a photograph, pixel by pixel."),
];

afterAll(() => store.setSetting("search", { engines: ["keyword"] }));

test("semantic search ranks the bookmark on the topic first, and finds nothing for a made-up query", async () => {
  store.setSetting("search", { engines: ["semantic"] });
  const index = createSearchIndex([]);
  await Promise.all(docs.map((d) => index.upsert(d)));
  const first = async (q: string) => (await index.search(q))[0]?.id;
  expect(await first("italian recipe")).toBe("quality:carbonara");
  expect(await first("how do I keep houseplants alive")).toBe("quality:ferns");
  expect(await first("UI design principles")).toBe("quality:interfaces"); // "ui" is inside "build"
  expect(await first("AI image segmentation")).toBe("quality:segment");
  expect((await index.search("italian recipe")).map(h => h.id)).not.toContain("quality:tax");
  expect(await index.search("qzxv plorth")).toEqual([]);
});

test("an image is found by what it shows", async () => {
  const media = mkdtempSync(join(tmpdir(), "bookmarkest-quality-"));
  const square = async (name: string, background: string) => {
    await sharp({ create: { width: 64, height: 64, channels: 3, background } }).png().toFile(join(media, `${name}.png`));
    return bookmark(name, "", { attachments: [{ type: "image", url: `https://example.com/${name}.png`, path: `${name}.png` }] });
  };
  const ctx: SearchContext = { dir: media, settings: {}, log() {}, signal: new AbortController().signal, mediaFile: (a) => a.path && join(media, a.path) };
  const semantic = createSemantic(DEFAULT_SPEC);
  await semantic.index([await square("red", "#ff0000"), await square("blue", "#0000ff")], ctx);
  expect((await semantic.query("a red square", 10, ctx))[0]?.id).toBe("quality:red");
  expect((await semantic.query("a blue square", 10, ctx))[0]?.id).toBe("quality:blue");
});

test("the reranker puts the relevant bookmark first", async () => {
  const ctx: SearchContext = {
    dir: "", settings: Object.fromEntries(reranker.settings!.map((f) => [f.key, f.default])), log() {},
    signal: new AbortController().signal, mediaFile: () => undefined,
  };
  expect((await reranker.rerank("how do I keep my houseplants alive", docs, ctx))[0]!.id).toBe("quality:ferns");
  expect((await reranker.rerank("when to see autumn colours in Japan's old capital", docs, ctx))[0]!.id).toBe("quality:kyoto");
});
