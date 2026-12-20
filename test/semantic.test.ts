// Semantic indexing with the model faked: what gets embedded, what is skipped, and what is never embedded twice.
// The real model's ranking is checked in test/heavy/search-quality.test.ts.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Attachment, Bookmark, SearchContext } from "../src/contracts";
import { DEFAULT_SPEC } from "../src/search/embedding-model";
import { createSemantic } from "../src/search/semantic";
import { fakeEmbedder } from "./fake-embedder";

// red-square.png shows a red square; a video is blue for 4s, red for 4s, then blue again.
const fake = fakeEmbedder(r => "image" in r
  ? (basename(r.image).startsWith("broken") ? null : basename(r.image, ".png").replace("-", " "))
  : r.start >= 10 ? null : r.start >= 4 && r.start < 8 ? "red square" : "blue square");
afterAll(fake.restore);

const semantic = createSemantic(DEFAULT_SPEC);
const logged: string[] = [];
const ctx: SearchContext = {
  dir: mkdtempSync(join(tmpdir(), "bookmarkest-semantic-")),
  settings: {},
  log: (message) => logged.push(message),
  signal: new AbortController().signal,
  mediaFile: (a) => a.path && join("/media", a.path),
};
const bookmark = (externalId: string, extra: Partial<Bookmark> = {}): Bookmark => ({
  id: `sem:${externalId}`, accountId: "sem", plugin: "test", externalId, url: `https://example.com/${externalId}`, text: "",
  savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [], ...extra,
});
const image = (name: string): Attachment => ({ type: "image", url: `https://example.com/${name}`, path: name, bytes: 1 });
const ids = async (query: string) => (await semantic.query(query, 10, ctx)).map(hit => hit.id);

test("saved images are searchable; unreadable and never-downloaded ones are skipped; unchanged bookmarks are not embedded again", async () => {
  const library = [
    bookmark("red", { attachments: [image("red-square.png")] }),
    bookmark("blue", { attachments: [image("blue-square.png"), image("broken.png")] }),
    bookmark("remote", { attachments: [{ type: "image", url: "https://example.com/red-square.png" }] }),
  ];
  await semantic.index(library, ctx);
  expect(logged).toEqual(["skipped unreadable image of sem:blue"]);
  expect(await ids("a red square")).toEqual(["sem:red"]);
  expect(await ids("a blue square")).toEqual(["sem:blue"]);

  const before = fake.requests.length;
  await semantic.index(library, ctx);
  expect(fake.requests.length).toBe(before);

  await semantic.remove(["sem:red"], ctx);
  expect(await ids("a red square")).toEqual([]);
});

test.skipIf(!Bun.which("ffmpeg"))("adjacent matching video windows merge and a later repeat stays separate", async () => {
  const film = bookmark("film", { attachments: [{ type: "video", url: "https://example.com/video", path: "missing.mp4" }] });
  await semantic.index([film], ctx);
  expect((await semantic.query("a blue square", 10, ctx)).find(h => h.id === film.id)?.moments?.toSorted((a, b) => a.start - b.start))
    .toEqual([{ start: 0, end: 4 }, { start: 8, end: 10 }]);
});

test("a spoken topic returns the passage that discusses it", async () => {
  const talk = bookmark("talk", { transcript: [
    { start: 0, end: 4, text: "The chess grandmaster sacrificed his queen in the endgame." },
    { start: 80, end: 85, text: "Water ferns twice a week and move them out of direct sun." },
  ] });
  await semantic.index([talk], ctx);
  expect((await semantic.query("water ferns twice a week, move them out of direct sun", 10, ctx)).find(h => h.id === talk.id)?.moments?.[0]).toEqual({ start: 80, end: 85 });
});

test("a passage near the end of a long PDF is found, though the model reads only the start", async () => {
  const pdf = bookmark("pdf", { pdf: { status: "searchable", pages: 12, text:
    "The rehearsal schedule lists piano, strings, and brass. ".repeat(120) + "Water ferns twice a week and move them out of direct sun. ".repeat(6) } });
  await semantic.index([pdf], ctx);
  expect(await ids("water ferns twice a week, move them out of direct sun")).toContain(pdf.id);
});
