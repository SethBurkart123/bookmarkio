import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import steam, { type Meta } from "../plugins/steam";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from store.steampowered.com/api/appdetails; content invented.
const APP = (id: string) => ({
  [id]: {
    success: true,
    data: {
      type: "game",
      name: "Lantern Keeper",
      steam_appid: Number(id),
      is_free: false,
      short_description: "Keep the &quot;lights&quot; on &amp; the moths out.",
      detailed_description: '<p>Keep the &quot;lights&quot; on &amp; the moths out.</p><img src="https://cdn.example/details.jpg">',
      header_image: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg?t=1`,
      developers: ["Moth Works"],
      publishers: ["Moth Works", "Paper Press"],
      genres: [{ id: "1", description: "Action" }, { id: "25", description: "Adventure" }],
      release_date: { coming_soon: false, date: "Apr 18, 2011" },
      price_overview: { currency: "USD", initial: 1999, final: 999, discount_percent: 50, initial_formatted: "$19.99", final_formatted: "$9.99" },
      platforms: { windows: true, mac: false, linux: true },
      metacritic: { score: 88, url: "https://www.metacritic.com/game/x" },
      recommendations: { total: 12345 },
      movies: [
        { mp4: { max: "https://cdn.example/trailer.mp4", 480: "https://cdn.example/trailer-480.mp4" } },
        { hls_h264: "https://cdn.example/preview.m3u8?t=1" },
        { webm: { 480: "https://cdn.example/teaser.webm" } },
      ],
      screenshots: [{ id: 0, path_thumbnail: "https://cdn.example/ss_1.600x338.jpg", path_full: "https://cdn.example/ss_1.1920x1080.jpg" }],
    },
  },
});

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL) => Response.json(APP(url.searchParams.get("appids")!));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "Steam", description: "Page description", image: "https://cdn.example/og.jpg" };
const claim = (href: string) => readPlugin(steam, href, page);

test.each(["https://store.steampowered.com/app/4242", "https://store.steampowered.com/app/4242/Lantern_Keeper/", "https://store.steampowered.com/app/4242?snr=1_7"])("%s is app 4242", async (href) => {
  const item = (await claim(href))!;
  expect(requested.at(-1)).toBe("https://store.steampowered.com/api/appdetails?appids=4242&cc=us&l=english");
  expect(item).toMatchObject({ externalId: "4242", url: "https://store.steampowered.com/app/4242", title: "Lantern Keeper", author: "Moth Works", createdAt: "2011-04-18T00:00:00.000Z" });
  expect(item.text).toContain('Keep the "lights" on & the moths out.');
  expect(item.attachments).toMatchObject([
    { type: "image", url: "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4242/header.jpg?t=1", width: 460, height: 215, alt: "Lantern Keeper" },
    { type: "image", url: "https://cdn.example/ss_1.1920x1080.jpg", width: 600, height: 338 },
    { type: "video", url: "https://cdn.example/trailer.mp4", width: 1280, height: 720 },
    { type: "video", url: "https://cdn.example/preview.m3u8?t=1", width: 1280, height: 720 },
    { type: "video", url: "https://cdn.example/teaser.webm", width: 1280, height: 720 },
    { type: "image", url: "https://cdn.example/details.jpg" },
  ]);
  expect(item.meta).toMatchObject({
    developers: ["Moth Works"],
    publishers: ["Moth Works", "Paper Press"],
    genres: ["Action", "Adventure"],
    price: "$9.99",
    was: "$19.99",
    discount: 50,
    released: "Apr 18, 2011",
    platforms: ["windows", "linux"],
    metacritic: 88,
    recommendations: 12345,
    description: 'Keep the "lights" on & the moths out.',
  } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/app/4242", "https://store.steampowered.com/sub/4242", "https://steamcommunity.com/app/4242", "https://store.steampowered.com/app/abc"]) {
    expect(steam.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing or empty API falls back to the page", async () => {
  for (const fail of [() => new Response("busy", { status: 429 }), () => { throw new Error("offline"); }, () => Response.json({ "4242": { success: false } })]) {
    answer = fail;
    expect(await claim("https://store.steampowered.com/app/4242/x")).toMatchObject({ externalId: "4242", url: "https://store.steampowered.com/app/4242", title: "Page title", text: "Page description", attachments: [{ type: "image", url: "https://cdn.example/og.jpg" }] });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { developers: [hostile], publishers: [hostile], genres: [hostile], price: hostile, was: hostile, released: hostile, platforms: ["mac"], description: hostile };
  const b: Bookmark<Meta> = { id: "steam:1", accountId: "steam", plugin: "steam", externalId: "1", url: "https://store.steampowered.com/app/1", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(steam, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(steam, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
