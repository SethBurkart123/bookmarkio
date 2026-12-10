import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import spotify from "../plugins/spotify";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic oEmbed in Spotify's shape; content invented.
const OEMBED = { version: "1.0", type: "rich", provider_name: "Spotify", title: "Paper Lanterns", thumbnail_url: "https://image-cdn-ak.spotifycdn.com/image/cover", thumbnail_width: 300, thumbnail_height: 300 };

const realFetch = globalThis.fetch;
const fetched: string[] = [];
let apiDown = false;
let description = "";
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  fetched.push(url);
  if (url.startsWith("https://spotify.link/")) return new Response(null, { status: 307, headers: { location: "https://open.spotify.com/track/1a2B3c?si=x" } });
  if (url.startsWith("https://open.spotify.com/oembed")) return apiDown ? new Response("", { status: 500 }) : Response.json(OEMBED);
  if (apiDown) return new Response("", { status: 500 });
  return Object.defineProperty(new Response(`<meta property="og:description" content="${Bun.escapeHTML(description)}"/>`), "url", { value: url });
}) as typeof fetch;
afterAll(() => void (globalThis.fetch = realFetch));

const page: LinkMeta = { url: "https://open.spotify.com/x", title: "Page title", siteName: "Spotify", image: "https://i.scdn.co/image/og" };
const claim = (link: string, og = "") => ((description = og), readPlugin(spotify, link, page));

test("a track, from every link form, with artist, album and year", async () => {
  for (const link of ["https://open.spotify.com/track/1a2B3c", "https://open.spotify.com/intl-de/track/1a2B3c?si=abc", "https://spotify.link/AbCd12"])
    expect(await claim(link, "Mira Vale · Night Ferry · Song · 2019")).toMatchObject({
      externalId: "track:1a2B3c",
      url: "https://open.spotify.com/track/1a2B3c",
      title: "Paper Lanterns",
      author: "Mira Vale",
      attachments: [{ type: "image", url: OEMBED.thumbnail_url }],
      meta: { kind: "track", artist: "Mira Vale", album: "Night Ferry", year: "2019" },
    });
});

test("every other kind, its fields from the page description", async () => {
  expect((await claim("https://open.spotify.com/album/9z", "Mira Vale · Album · 2019 · 10 songs"))?.meta).toEqual({ kind: "album", artist: "Mira Vale", year: "2019", count: "10 songs" });
  expect((await claim("https://open.spotify.com/playlist/9z", "Playlist · Sam Field · 42 items · 3 saves"))?.meta).toEqual({ kind: "playlist", owner: "Sam Field", count: "42 items" });
  expect((await claim("https://open.spotify.com/playlist/9z", "Calm songs for rainy days."))?.meta).toEqual({ kind: "playlist", description: "Calm songs for rainy days." });
  expect((await claim("https://open.spotify.com/episode/9z", "Listen to this episode from Tide Talk on Spotify. We talk tides."))?.meta).toEqual({ kind: "episode", show: "Tide Talk" });
  expect((await claim("https://open.spotify.com/artist/9z", "Artist · 1.2M monthly listeners."))?.meta).toEqual({ kind: "artist", listeners: "1.2M" });
  expect((await claim("https://open.spotify.com/show/9z", "A show about tides."))?.meta).toEqual({ kind: "show", description: "A show about tides." });
});

test("a foreign link is passed without a request", async () => {
  fetched.length = 0;
  for (const link of ["https://example.com/track/1", "https://open.spotify.com/", "https://open.spotify.com/user/someone", "https://spotify.com/track/1"]) {
    expect(spotify.match?.(new URL(link))).toBeFalsy();
    expect(await claim(link)).toBeUndefined();
  }
  expect(fetched).toEqual([]);
});

test("the page fills in when the API fails", async () => {
  apiDown = true;
  const item = await claim("https://open.spotify.com/track/1a2B3c");
  apiDown = false;
  expect(item).toMatchObject({ externalId: "track:1a2B3c", title: "Page title", attachments: [{ url: "https://i.scdn.co/image/og" }], meta: { kind: "track" } });
});

test("render escapes hostile text", async () => {
  const item = (await claim("https://open.spotify.com/track/1a2B3c", "<img src=x onerror=alert(1)> · Night Ferry · Song · 2019"))!;
  const b = { ...item, id: "spotify:1", accountId: "spotify", plugin: "spotify", savedAt: "", attachments: item.attachments!, meta: item.meta!, title: "<img src=x onerror=alert(1)>", collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(spotify, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(spotify, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  }
});
