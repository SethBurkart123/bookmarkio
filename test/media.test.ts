import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MEDIA_POLICY, type Attachment, type Bookmark, type MediaPolicy } from "../src/contracts";
import { createMedia, keepUpload } from "../src/media";
import { paths } from "../src/paths";
import { store } from "../src/store";

const LIMIT = 1024; // maxMb below, in bytes
const PNG = new Uint8Array(200).fill(1);
const MP4 = new Uint8Array(300).fill(2);
const BIG = new Uint8Array(LIMIT * 4);

let inFlight = 0;
let maxInFlight = 0;
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Bun.sleep(10);
    inFlight--;
    const path = new URL(req.url).pathname;
    if (path.startsWith("/img")) return new Response(PNG, { headers: { "content-type": "image/png" } });
    if (path === "/clip.mp4") return new Response(MP4, { headers: { "content-type": "video/mp4" } });
    if (path === "/big.bin") return new Response(BIG);
    if (path === "/chunked")
      return new Response(
        new ReadableStream({
          async pull(c) {
            await Bun.sleep(1);
            c.enqueue(new Uint8Array(512));
          },
        }),
      );
    return new Response("nope", { status: 404 });
  },
});
afterAll(() => server.stop(true));

const media = createMedia();
const policy = (p: Partial<MediaPolicy>): MediaPolicy => ({ ...DEFAULT_MEDIA_POLICY, maxMb: LIMIT / 1024 / 1024, ...p });
const url = (path: string) => `${server.url.origin}${path}`;

let n = 0;
/** Stores a bookmark on a fresh account and returns it. */
function bookmark(attachments: [Attachment["type"], string][], accountPolicy?: MediaPolicy, accountId = `acc${++n}`): Bookmark {
  if (!store.account(accountId)) store.saveAccount({ id: accountId, plugin: "test", profile: accountId, status: "idle", enabled: true, media: accountPolicy });
  const b: Bookmark = {
    id: `${accountId}:${++n}`,
    accountId,
    plugin: "test",
    externalId: String(n),
    url: "https://example.com",
    text: "",
    savedAt: new Date().toISOString(),
    attachments: attachments.map(([type, path]) => ({ type, url: url(path) })),
    meta: {},
    collections: [],
    tags: [],
  };
  store.saveBookmark(b);
  return b;
}
const stored = (b: Bookmark) => store.bookmarks({ ids: [b.id] })[0]!.attachments;
const filesOf = (accountId: string) => (existsSync(join(paths.media, accountId)) ? readdirSync(join(paths.media, accountId)) : []);

test("images on: saved to disk, stored on the bookmark, counted in usage", async () => {
  store.setSetting("media", policy({}));
  const b = bookmark([["image", "/img.png"]]);
  await media.save(b);
  const [a] = stored(b);
  expect(a!.path).toMatch(new RegExp(`^${b.accountId}/[0-9a-f]{40}\\.png$`));
  expect(a!.bytes).toBe(PNG.length);
  expect(await Bun.file(join(paths.media, a!.path!)).bytes()).toEqual(PNG);
  expect((await media.usage())[b.accountId]).toBe(PNG.length);
});

test("videos follow their switch", async () => {
  store.setSetting("media", policy({}));
  const off = bookmark([["video", "/clip.mp4"]]);
  await media.save(off);
  expect(stored(off)[0]!.path).toBeUndefined();

  store.setSetting("media", policy({ videos: true }));
  const on = bookmark([["video", "/clip.mp4"]]);
  await media.save(on);
  expect(stored(on)[0]!.bytes).toBe(MP4.length);
});

test("saveOne saves a video the switches leave out, keeps it on the bookmark, and throws when it cannot", async () => {
  const b = bookmark([["video", "/clip.mp4"], ["video", "/missing"], ["video", "/big.bin"]], policy({ videos: false }));
  const a = await media.saveOne(b, 0);
  expect(stored(b)[0]).toEqual(a);
  expect(await Bun.file(join(paths.media, a.path!)).bytes()).toEqual(MP4);
  expect(await media.saveOne({ ...b, attachments: stored(b) }, 0)).toEqual(a); // already saved: no second download
  await expect(media.saveOne(b, 1)).rejects.toThrow("HTTP 404");
  await expect(media.saveOne(b, 2)).rejects.toThrow("over the size limit");
});

test("over maxMb is skipped with and without Content-Length, leaving no partial file", async () => {
  store.setSetting("media", policy({ other: true }));
  const b = bookmark([["other", "/big.bin"], ["other", "/chunked"]]);
  await media.save(b);
  expect(stored(b).every((a) => !a.path)).toBe(true);
  expect(filesOf(b.accountId)).toEqual([]);
});

test("enabled: false saves nothing", async () => {
  store.setSetting("media", policy({ enabled: false }));
  const b = bookmark([["image", "/img.png"]]);
  await media.save(b);
  expect(stored(b)[0]!.path).toBeUndefined();
});

test("an account policy beats the global one", async () => {
  store.setSetting("media", policy({ enabled: false }));
  const b = bookmark([["image", "/img.png"]], policy({}));
  await media.save(b);
  expect(stored(b)[0]!.path).toBeDefined();
});

test("a 404 does not throw and the other attachments still save", async () => {
  store.setSetting("media", policy({}));
  const b = bookmark([["image", "/missing.png"], ["image", "/img2.png"]]);
  await media.save(b);
  expect(stored(b).map((a) => a.bytes)).toEqual([undefined, PNG.length]);
});

test("delete(accountId) removes that account's files and clears its bookmarks only", async () => {
  store.setSetting("media", policy({}));
  const gone = bookmark([["image", "/img.png"]]);
  const kept = bookmark([["image", "/img.png"]]);
  await Promise.all([media.save(gone), media.save(kept)]);

  await media.delete(gone.accountId);
  expect(filesOf(gone.accountId)).toEqual([]);
  expect(stored(gone)[0]).toEqual({ type: "image", url: url("/img.png") });
  expect(filesOf(kept.accountId)).toHaveLength(1);
  expect(stored(kept)[0]!.path).toBeDefined();
  expect((await media.usage())[gone.accountId]).toBeUndefined();
});

test("uploads are stored once by content and outlive deleting all media", async () => {
  const first = await keepUpload(new Blob(["same"]), "../../a.PDF");
  expect(first.path).toBe(`files/${first.sha}.pdf`);
  expect(await keepUpload(new Blob(["same"]), "b.pdf")).toEqual(first);
  await media.delete();
  await media.delete("files");
  expect(existsSync(join(paths.media, first.path))).toBe(true);
});

test("20 bookmarks at once never have more than 4 downloads in flight", async () => {
  store.setSetting("media", policy({}));
  const accountId = "many";
  const many = Array.from({ length: 20 }, (_, i) => bookmark([["image", `/img-${i}.png`]], undefined, accountId));
  maxInFlight = 0;
  await Promise.all(many.map((b) => media.save(b)));
  expect(maxInFlight).toBe(4);
  expect(filesOf(accountId)).toHaveLength(20);
});
