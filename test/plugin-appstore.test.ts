import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import appstore, { type Meta } from "../plugins/appstore";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from itunes.apple.com/lookup; content invented.
const LOOKUP = {
  resultCount: 1,
  results: [{
    kind: "software",
    trackId: 1234567890,
    trackName: "Tide Notes",
    sellerName: "Harbor Labs LLC",
    artistName: "Harbor Labs",
    artworkUrl512: "https://is1-ssl.mzstatic.com/image/thumb/icon/512x512bb.jpg",
    formattedPrice: "$4.99",
    price: 4.99,
    averageUserRating: 4.64168,
    userRatingCount: 2048,
    primaryGenreName: "Productivity",
    screenshotUrls: ["https://is1-ssl.mzstatic.com/image/thumb/shot1/392x696bb.png"],
    ipadScreenshotUrls: ["https://is1-ssl.mzstatic.com/image/thumb/pad1/576x768bb.png"],
    appletvScreenshotUrls: ["https://is1-ssl.mzstatic.com/image/thumb/tv1/720x405bb.png"],
    description: "Write notes\nthat drift in with the tide.",
    version: "3.2",
    releaseDate: "2019-05-01T07:00:00Z",
    currentVersionReleaseDate: "2026-11-18T17:01:28Z",
  }],
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = () => Response.json(LOOKUP);
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer();
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "App Store", description: "Page description", image: "https://cdn.example/og.png" };
const claim = (href: string) => readPlugin(appstore, href, page);

test.each([
  ["https://apps.apple.com/gb/app/tide-notes/id1234567890", "gb"],
  ["https://apps.apple.com/gb/app/id1234567890?platform=iphone", "gb"],
  ["https://apps.apple.com/app/tide-notes/id1234567890", "us"],
])("%s is app 1234567890 in %s", async (href, cc) => {
  const item = (await claim(href))!;
  expect(requested.at(-1)).toBe(`https://itunes.apple.com/lookup?id=1234567890&country=${cc}`);
  expect(item).toMatchObject({ externalId: "1234567890", url: `https://apps.apple.com/${cc}/app/id1234567890`, title: "Tide Notes", author: "Harbor Labs LLC", createdAt: "2019-05-01T07:00:00Z" });
  expect(item.text).toContain("drift in with the tide");
  expect(item.attachments).toMatchObject([
    { type: "image", url: "https://is1-ssl.mzstatic.com/image/thumb/icon/512x512bb.jpg", width: 512, height: 512, alt: "Tide Notes" },
    { type: "image", url: "https://is1-ssl.mzstatic.com/image/thumb/shot1/392x696bb.png", width: 392, height: 696 },
    { type: "image", url: "https://is1-ssl.mzstatic.com/image/thumb/pad1/576x768bb.png", width: 576, height: 768 },
    { type: "image", url: "https://is1-ssl.mzstatic.com/image/thumb/tv1/720x405bb.png", width: 720, height: 405 },
  ]);
  expect(item.meta).toEqual({
    seller: "Harbor Labs LLC",
    genre: "Productivity",
    price: "$4.99",
    rating: 4.64168,
    ratings: 2048,
    version: "3.2",
    updatedAt: "2026-11-18T17:01:28Z",
    description: "Write notes\nthat drift in with the tide.",
  } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/us/app/x/id1234567890", "https://apps.apple.com/us/developer/harbor/id99", "https://music.apple.com/us/album/x/id1234567890", "https://apps.apple.com/us/app/x/idabc"]) {
    expect(appstore.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing or empty API falls back to the page", async () => {
  for (const fail of [() => new Response("busy", { status: 503 }), () => { throw new Error("offline"); }, () => Response.json({ resultCount: 0, results: [] })]) {
    answer = fail;
    expect(await claim("https://apps.apple.com/de/app/x/id1234567890")).toMatchObject({ externalId: "1234567890", url: "https://apps.apple.com/de/app/id1234567890", title: "Page title", text: "Page description", attachments: [{ type: "image", url: "https://cdn.example/og.png" }] });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { seller: hostile, genre: hostile, price: hostile, rating: 3, ratings: 9, version: hostile, description: hostile };
  const b: Bookmark<Meta> = { id: "appstore:1", accountId: "appstore", plugin: "appstore", externalId: "1", url: "https://apps.apple.com/us/app/id1", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(appstore, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(appstore, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
