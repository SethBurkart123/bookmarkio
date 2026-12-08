import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { Attachment, Bookmark, SearchContext } from "../src/contracts";
import { DEFAULT_SPEC } from "../src/search/embedding-model";
import { createSemantic } from "../src/search/semantic";

const semantic = createSemantic(DEFAULT_SPEC);

const media = mkdtempSync(join(tmpdir(), "bookmarkest-images-"));
const logged: string[] = [];
const ctx: SearchContext = {
  dir: mkdtempSync(join(tmpdir(), "bookmarkest-images-index-")),
  settings: {},
  log: (message) => logged.push(message),
  signal: new AbortController().signal,
  mediaFile: (a) => a.path && join(media, a.path),
};

const bookmark = (externalId: string, attachments: Attachment[]): Bookmark => ({
  id: `images:${externalId}`, accountId: "images", plugin: "test", externalId, url: `https://example.com/${externalId}`, text: "",
  savedAt: "2026-01-01T00:00:00Z", attachments, meta: {}, collections: [], tags: [],
});

async function square(name: string, background: string): Promise<Attachment> {
  const { size } = await sharp({ create: { width: 64, height: 64, channels: 3, background } }).png().toFile(join(media, `${name}.png`));
  return { type: "image", url: `https://example.com/${name}.png`, path: `${name}.png`, bytes: size };
}

test("finds a bookmark by what its saved image shows", async () => {
  await Bun.write(join(media, "broken.png"), "not an image");
  const library = [
    bookmark("red", [await square("red", "#ff0000")]),
    bookmark("blue", [await square("blue", "#0000ff"), { type: "image", url: "https://example.com/broken.png", path: "broken.png", bytes: 12 }]),
    bookmark("green", [await square("green", "#00ff00")]),
    bookmark("remote", [{ type: "image", url: "https://example.com/red.png" }]), // never downloaded
  ];
  await semantic.index([{ ...library[3]!, text: "Tax returns" }], ctx);
  const startImages = performance.now();
  await semantic.index(library, ctx);
  console.log(`warm image index: ${((performance.now() - startImages) / 3).toFixed(0)} ms/image`);
  expect(logged).toEqual([expect.stringMatching(/^using (webgpu|cpu)$/), "skipped unreadable image of images:blue"]);

  const ids = async (query: string) => (await semantic.query(query, 10, ctx)).map((hit) => hit.id);
  expect((await ids("a red square"))[0]).toBe("images:red");
  expect((await ids("a blue square"))[0]).toBe("images:blue");
  expect(await ids("a red square")).not.toContain("images:remote");

  // Unchanged bookmarks cost no model call.
  const start = performance.now();
  await semantic.index(library, ctx);
  expect(performance.now() - start).toBeLessThan(20);
  expect(logged).toHaveLength(2);

  await semantic.remove(["images:red"], ctx);
  expect(await ids("a red square")).not.toContain("images:red");
}, 300_000);

test.skipIf(!Bun.which("ffmpeg"))("adjacent matching video windows merge and a later repeat stays separate", async () => {
  const path = join(media, "colors.mp4");
  await Bun.$`ffmpeg -nostdin -v error -f lavfi -i color=blue:s=64x64:d=4 -f lavfi -i color=red:s=64x64:d=4 -f lavfi -i color=blue:s=64x64:d=1 -filter_complex concat=n=3:v=1:a=0 -y ${path}`;
  const video = bookmark("film", [{ type: "video", url: "https://example.com/video", path: "colors.mp4" }]);
  await semantic.index([video], ctx);
  expect((await semantic.query("a blue square", 10, ctx)).find(h => h.id === video.id)?.moments?.toSorted((a, b) => a.start - b.start)).toEqual([{ start: 0, end: 4 }, { start: 8, end: Bun.which("ffprobe") ? 9 : 10 }]);
}, 120_000);

test("a spoken topic returns the passage that discusses it", async () => {
  const clip = { ...bookmark("talk", []), transcript: [
    { start: 0, end: 4, text: "The chess grandmaster sacrificed his queen in the endgame." },
    { start: 80, end: 85, text: "Water ferns twice a week and move them out of direct sun." },
  ] };
  await semantic.index([clip], ctx);
  const matches = await semantic.query("watering ferns and keeping them out of direct sunlight", 10, ctx);
  expect(matches.find(h => h.id === clip.id)?.moments?.[0]).toEqual({ start: 80, end: 85 });
}, 120_000);

test("semantic search finds a passage near the end of a saved PDF", async () => {
  const pdf: Bookmark = {
    ...bookmark("long-document", []),
    pdf: { status: "searchable", pages: 12, text:
      "The rehearsal schedule lists piano, strings, and brass. ".repeat(120) +
      "Water ferns twice a week and move them out of direct sun. ".repeat(6) },
  };
  await semantic.index([pdf], ctx);
  expect((await semantic.query("watering ferns and keeping them out of direct sunlight", 10, ctx)).map(hit => hit.id)).toContain(pdf.id);
}, 120_000);
