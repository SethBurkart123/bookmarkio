import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { Attachment, Bookmark, SearchContext } from "../src/contracts";
import { images } from "../src/search/images";

const media = mkdtempSync(join(tmpdir(), "bookmarkest-images-"));
const logged: string[] = [];
const ctx: SearchContext = {
  dir: mkdtempSync(join(tmpdir(), "bookmarkest-images-index-")),
  settings: { model: "Xenova/clip-vit-base-patch32" },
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
  await images.index(library, ctx);
  expect(logged).toEqual(["skipped an unreadable image of images:blue"]);

  const ids = async (query: string) => (await images.query(query, 10, ctx)).map((hit) => hit.id);
  expect((await ids("a red square"))[0]).toBe("images:red");
  expect((await ids("a blue square"))[0]).toBe("images:blue");
  expect(await ids("a red square")).not.toContain("images:remote");

  // Unchanged bookmarks cost no model call.
  const start = performance.now();
  await images.index(library, ctx);
  expect(performance.now() - start).toBeLessThan(20);
  expect(logged).toHaveLength(1);

  await images.remove(["images:red"], ctx);
  expect(await ids("a red square")).not.toContain("images:red");
}, 300_000);
