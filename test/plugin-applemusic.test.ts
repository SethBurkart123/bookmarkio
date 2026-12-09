import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import applemusic, { type Meta } from "../plugins/applemusic";

// Shape copied from itunes.apple.com/lookup; content invented.
const RESULT = { collectionName: "Teacup Sessions", trackName: "Folding Song", artistName: "Ada Example", artworkUrl100: "https://is1-ssl.mzstatic.com/a/100x100bb.jpg", previewUrl: "https://audio-ssl.itunes.apple.com/preview.m4a", primaryGenreName: "Jazz", releaseDate: "2021-03-04T08:00:00Z", trackCount: 9 };

const realFetch = globalThis.fetch;
const requested: string[] = [];
let fail = false;
outbound.allowPrivate = true;
globalThis.fetch = (async (input: string | URL | Request) => {
  requested.push(String(input));
  return fail ? new Response("", { status: 500 }) : Response.json({ resultCount: 1, results: [RESULT] });
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "https://music.apple.com/", siteName: "Apple Music", title: "Page title", image: "https://example.com/og.jpg" };

test("a song saves its 600px artwork and preview", async () => {
  const item = await applemusic.fromUrl(new URL("https://music.apple.com/us/album/teacup-sessions/111?i=222"), page);
  expect(requested.at(-1)).toBe("https://itunes.apple.com/lookup?id=222&country=us");
  expect(item).toMatchObject({ externalId: "song:222", title: "Folding Song", author: "Ada Example", attachments: [{ type: "image", url: "https://is1-ssl.mzstatic.com/a/600x600bb.jpg" }, { type: "other", url: "https://audio-ssl.itunes.apple.com/preview.m4a" }] });
  expect(item!.meta).toEqual({ kind: "song", artist: "Ada Example", genre: "Jazz", year: "2021", count: undefined });
});

test("album, artist and podcast links", async () => {
  expect(await applemusic.fromUrl(new URL("https://music.apple.com/gb/album/teacup-sessions/111"), page)).toMatchObject({ externalId: "album:111", title: "Teacup Sessions", meta: { count: 9 } });
  expect(await applemusic.fromUrl(new URL("https://music.apple.com/us/artist/ada-example/333"), page)).toMatchObject({ externalId: "artist:333", title: "Ada Example" });
  expect(await applemusic.fromUrl(new URL("https://podcasts.apple.com/us/podcast/teacup-talk/id444"), page)).toMatchObject({ externalId: "podcast:444", url: "https://podcasts.apple.com/us/podcast/id444" });
});

test("a foreign link makes no request", async () => {
  const before = requested.length;
  expect(await applemusic.fromUrl(new URL("https://example.com/us/album/x/1"), page)).toBeUndefined();
  expect(requested.length).toBe(before);
});

test("a failed lookup falls back to the page", async () => {
  fail = true;
  expect(await applemusic.fromUrl(new URL("https://music.apple.com/us/album/x/1"), page)).toMatchObject({ title: "Page title", attachments: [{ url: "https://example.com/og.jpg" }] });
  fail = false;
});

test("render escapes hostile text", () => {
  const out = String(applemusic.render({ title: "<img onerror=alert(1)>", attachments: [], meta: { kind: "album" } satisfies Meta } as unknown as Bookmark, "detail"));
  expect(out).not.toContain("<img onerror");
});
