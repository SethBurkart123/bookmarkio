import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import soundcloud from "../plugins/soundcloud";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic oEmbed and page tags in SoundCloud's shape; content invented.
const embed = (kind: string) => ({ version: 1.0, type: "rich", provider_name: "SoundCloud", title: "Tidal Loops by Wave Club", description: "Recorded at the pier,&nbsp;<a href=\"https://example.com\">notes</a> &amp; more", thumbnail_url: "https://i1.sndcdn.com/artworks-1-t500x500.jpg", html: `<iframe src="https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2F${kind}%2F42&show_artwork=true"></iframe>`, author_name: "Wave Club", author_url: "https://soundcloud.com/waveclub" });
const PAGE = `<meta property="soundcloud:play_count" content="12345" /><meta property="soundcloud:like_count" content="678" /><meta property="soundcloud:comments_count" content="9" />
<time pubdate>2019-06-01T08:00:00Z</time><meta itemprop="duration" content="PT00H04M05S" /><section class="comments">
<h2>Comment by <a href="/listener">Listener &amp; Co</a></h2>
<p>Love this &lt;3</p>
<time pubdate>2024-01-01T00:00:00Z</time>
</section>`;

const realFetch = globalThis.fetch;
const requested: string[] = [];
let apiDown = false;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  requested.push(url);
  if (apiDown) return new Response("", { status: 503 });
  if (!url.startsWith("https://soundcloud.com/oembed")) return new Response(PAGE);
  const target = new URL(url).searchParams.get("url")!;
  return Response.json(embed(target.endsWith("/waveclub/likes-of-mine") ? "users" : target.includes("/sets/") ? "playlists" : "tracks"));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "SoundCloud", description: "Page description", image: "https://i1.sndcdn.com/og.jpg" });
const item = (link: string) => readPlugin(soundcloud, link, page(link));

for (const link of ["https://soundcloud.com/waveclub/tidal-loops", "https://m.soundcloud.com/WaveClub/tidal-loops?in=x"])
  test(`claims ${link}`, async () => {
    expect(await item(link)).toMatchObject({
      externalId: "waveclub/tidal-loops",
      url: "https://soundcloud.com/waveclub/tidal-loops",
      title: "Tidal Loops",
      text: "Recorded at the pier, notes & more",
      author: "Wave Club",
      createdAt: "2019-06-01T08:00:00Z",
      attachments: [{ type: "image", url: "https://i1.sndcdn.com/artworks-1-t500x500.jpg" }],
      meta: { kind: "track", authorUrl: "https://soundcloud.com/waveclub", duration: 245, plays: 12345, likes: 678, comments: 9, thread: [{ author: "Listener & Co", text: "Love this <3", date: "2024-01-01T00:00:00Z" }] },
    });
  });

test("a set and a secret link", async () => {
  expect(await item("https://soundcloud.com/waveclub/sets/summer")).toMatchObject({ externalId: "waveclub/sets/summer", meta: { kind: "set" } });
  expect(await item("https://soundcloud.com/waveclub/tidal-loops/s-AbC12")).toMatchObject({ externalId: "waveclub/tidal-loops", url: "https://soundcloud.com/waveclub/tidal-loops/s-AbC12" });
});

test("profiles and site pages are passed without a request", async () => {
  requested.length = 0;
  for (const link of ["https://example.com/a/b", "https://soundcloud.com/waveclub", "https://soundcloud.com/waveclub/likes", "https://soundcloud.com/waveclub/sets", "https://soundcloud.com/discover/sets", "https://soundcloud.com/you/library", "https://soundcloud.com.evil.test/a/b"]) {
    expect(soundcloud.match?.(new URL(link))).toBeFalsy();
    expect(await item(link)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a profile the paths miss is passed once the API names it", async () => {
  expect(await item("https://soundcloud.com/waveclub/likes-of-mine")).toBeUndefined();
});

test("the page fills in when the API fails", async () => {
  apiDown = true;
  const got = await item("https://soundcloud.com/waveclub/tidal-loops");
  apiDown = false;
  expect(got).toMatchObject({ externalId: "waveclub/tidal-loops", title: "Page title", text: "Page description", attachments: [{ url: "https://i1.sndcdn.com/og.jpg" }], meta: { kind: "track" } });
});

test("render escapes hostile text and shows duration and counts", async () => {
  const got = (await item("https://soundcloud.com/waveclub/tidal-loops"))!;
  const hostile = `<img src=x onerror=alert(1)>`;
  const b = { ...got, id: "soundcloud:1", accountId: "soundcloud", plugin: "soundcloud", savedAt: "", title: hostile, author: hostile, text: hostile, attachments: got.attachments!, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(soundcloud, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(soundcloud, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("4:05");
    expect(out).toContain('aria-label="Plays"');
  }
});
