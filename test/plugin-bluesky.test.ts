import { afterAll, beforeEach, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import bluesky, { type Meta } from "../plugins/bluesky";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const who = (did: string, handle: string, name: string) => ({ did, handle, displayName: name, avatar: `https://cdn.bsky.app/img/avatar/plain/${did}/a`, verification: { verifiedStatus: "none" } });
const view = (did: string, rkey: string, text: string, extra: object = {}) => ({
  uri: `at://${did}/app.bsky.feed.post/${rkey}`, author: did === DID ? who(DID, "alice.test", "Alice") : who(OTHER, "bob.test", "Bob"),
  record: { $type: "app.bsky.feed.post", text, createdAt: "2026-01-02T03:04:05.000Z", langs: ["en"] },
  replyCount: 2, repostCount: 3, likeCount: 1500, quoteCount: 0, ...extra,
});
const node = (post: object, more: object = {}) => ({ $type: "app.bsky.feed.defs#threadViewPost", post, ...more });

// "é " is 3 bytes in UTF-8 and 2 in UTF-16, so the facets prove the byte offsets are converted.
const focal = view(DID, "3focal", "é see example.com and #cats", {
  record: { text: "é see example.com and #cats", createdAt: "2026-01-02T03:04:05.000Z", langs: ["en"], facets: [
    { index: { byteStart: 7, byteEnd: 18 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://example.com/" }] },
    { index: { byteStart: 23, byteEnd: 28 }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "cats" }] },
  ] },
  embed: { $type: "app.bsky.embed.recordWithMedia#view",
    media: { $type: "app.bsky.embed.images#view", images: [{ thumb: "https://cdn.bsky.app/t/1", fullsize: "https://cdn.bsky.app/f/1", alt: "a cat", aspectRatio: { width: 4, height: 3 } }] },
    record: { record: { $type: "app.bsky.embed.record#viewRecord", uri: `at://${OTHER}/app.bsky.feed.post/3quoted`, author: who(OTHER, "bob.test", "Bob"),
      value: { text: "quoted words", createdAt: "2026-01-01T00:00:00.000Z" },
      embeds: [{ $type: "app.bsky.embed.video#view", playlist: "https://video.bsky.app/p.m3u8", thumbnail: "https://video.bsky.app/thumb.jpg", aspectRatio: { width: 9, height: 16 } }] } } },
});
const THREAD = node(focal, {
  parent: node(view(OTHER, "3parent", "a question")),
  replies: [node(view(OTHER, "3stranger", "not the author")), node(view(DID, "3next", "part two"), { replies: [node(view(DID, "3last", "part three"))] })],
});

const PAGE: LinkMeta = { url: "", title: "Alice (@alice.test)", siteName: "Bluesky", description: "fallback words" };
const realFetch = globalThis.fetch;
const requests: string[] = [];
let fail = false;
globalThis.fetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  requests.push(url.pathname.split("/").pop() + "?" + url.searchParams);
  if (fail) return new Response("rate limited", { status: 429 });
  if (url.pathname.endsWith("resolveHandle")) return Response.json({ did: DID });
  expect(url.searchParams.get("uri")).toBe(`at://${DID}/app.bsky.feed.post/3focal`);
  return Response.json({ thread: THREAD });
}) as typeof fetch;
afterAll(() => void (globalThis.fetch = realFetch));
beforeEach(() => { requests.length = 0; fail = false; });

const claim = (href: string) => readPlugin(bluesky, href, { ...PAGE, url: href });

test("a handle link resolves the DID, then reads the thread with parents, the self-thread, quote and facets", async () => {
  const item = (await claim("https://bsky.app/profile/alice.test/post/3focal"))!;
  expect(requests.map((r) => r.split("?")[0])).toEqual(["com.atproto.identity.resolveHandle", "app.bsky.feed.getPostThread"]);
  expect(item.externalId).toBe(`at://${DID}/app.bsky.feed.post/3focal`);
  expect(item.url).toBe("https://bsky.app/profile/alice.test/post/3focal");
  expect(item.author).toBe("Alice (@alice.test)");
  expect(item.attachments).toMatchObject([
    { type: "image", url: "https://cdn.bsky.app/f/1", width: 4, height: 3, alt: "a cat" },
    { type: "image", url: "https://video.bsky.app/thumb.jpg", width: 9, height: 16 },
    { type: "video", url: "https://bsky.app/profile/bob.test/post/3quoted", poster: "https://video.bsky.app/thumb.jpg", width: 9, height: 16 },
  ]);
  const m = item.meta as Meta;
  expect(m.entities).toEqual([
    { start: 6, end: 17, kind: "link", url: "https://example.com/" },
    { start: 22, end: 27, kind: "hashtag", url: "https://bsky.app/hashtag/cats" },
  ]);
  expect(m.text.slice(6, 17)).toBe("example.com");
  expect(m.media).toEqual([{ attachment: 0, type: "photo", width: 4, height: 3, alt: "a cat" }]);
  expect(m.quoted?.media[0]).toMatchObject({ attachment: 1, type: "video", poster: "https://video.bsky.app/thumb.jpg" });
  expect(m.counts).toEqual({ replies: 2, reposts: 3, likes: 1500, quotes: 0 });
  expect(m.replyingTo).toBe("bob.test");
  expect(m.parents!.map((p) => p.text)).toEqual(["a question"]);
  expect(m.thread!.map((p) => p.text)).toEqual(["part two", "part three"]);
  expect(m.replies).toMatchObject([{ text: "not the author", parent: focal.uri }]);
  expect(m.threadIndex).toBe(0);
  for (const words of ["é see example.com", "quoted words", "part three", "a question"]) expect(item.text).toContain(words);
});

test("a DID link skips the handle lookup", async () => {
  const item = await claim(`https://bsky.app/profile/${DID}/post/3focal`);
  expect(requests.map((r) => r.split("?")[0])).toEqual(["app.bsky.feed.getPostThread"]);
  expect(item!.externalId).toBe(`at://${DID}/app.bsky.feed.post/3focal`);
});

test("other links pass without a request", async () => {
  for (const href of ["https://example.com/profile/a/post/b", "https://bsky.app/profile/alice.test", "https://x.com/a/status/1"]) {
    expect(bluesky.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requests).toEqual([]);
});

test("an API failure falls back to the page", async () => {
  fail = true;
  const item = (await claim("https://bsky.app/profile/alice.test/post/3focal"))!;
  expect(item.externalId).toBe("at://alice.test/app.bsky.feed.post/3focal");
  expect(item.text).toBe("fallback words");
  expect((item.meta as Meta).author.name).toBe("Alice (@alice.test)");
});

test("render escapes hostile text in both views", async () => {
  const item = (await claim("https://bsky.app/profile/alice.test/post/3focal"))!;
  const evil = '<img src=x onerror="alert(1)">';
  const meta = { ...(item.meta as Meta), text: evil, entities: [], author: { name: evil, handle: "alice.test", verified: false } };
  const b: Bookmark<Meta> = { ...item, id: "a:1", accountId: "a", plugin: "bluesky", savedAt: "2026-01-03T00:00:00Z", attachments: item.attachments!, meta, collections: [], tags: [] };
  for (const v of ["card", "detail"] as const) {
    expect(renderView(bluesky, b, v).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(bluesky, b, v);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=");
    if (v === "detail") {
      expect(out).toContain("not the author");
      expect(out).toContain('data-play="2"');
    } else {
      expect(out).not.toContain("not the author");
    }
  }
});
