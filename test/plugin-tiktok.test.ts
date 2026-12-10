import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import tiktok from "../plugins/tiktok";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic oEmbed in TikTok's shape; content invented.
const OEMBED = { version: "1.0", type: "video", title: "Morning pour over #coffee #slowliving", author_name: "Bean Lab", author_url: "https://www.tiktok.com/@beanlab", author_unique_id: "beanlab", thumbnail_url: "https://p16.tiktokcdn.com/poster.jpeg", thumbnail_width: 720, thumbnail_height: 1280, provider_name: "TikTok" };
const ID = "7076216463306657030";
const CANONICAL = `https://www.tiktok.com/@beanlab/video/${ID}`;

const realFetch = globalThis.fetch;
const fetched: string[] = [];
let apiDown = false;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  fetched.push(url);
  if (url.startsWith("https://vm.tiktok.com/") || url.startsWith("https://www.tiktok.com/t/")) return new Response(null, { status: 301, headers: { location: `${CANONICAL}?_r=1` } });
  if (url.startsWith("https://www.tiktok.com/oembed")) return apiDown ? new Response("", { status: 429 }) : Response.json(OEMBED);
  return Object.defineProperty(new Response(""), "url", { value: url });
}) as typeof fetch;
afterAll(() => void (globalThis.fetch = realFetch));

const page = (url: string): LinkMeta => ({ url, title: "TikTok - Make Your Day", siteName: "TikTok", description: "Bean Lab on TikTok", image: "https://p16.tiktokcdn.com/og.jpeg" });

for (const link of [CANONICAL, `https://m.tiktok.com/@beanlab/video/${ID}?lang=en`, "https://vm.tiktok.com/ZMabc123/", "https://www.tiktok.com/t/ZTabc123/"])
  test(`claims ${link}`, async () => {
    expect(tiktok.match?.(new URL(link))).toBeTruthy();
    const item = await readPlugin(tiktok, link, page(link));
    expect(item).toMatchObject({
      externalId: ID,
      url: CANONICAL,
      text: OEMBED.title,
      author: "Bean Lab",
      createdAt: "2022-03-17T23:33:53.000Z",
      attachments: [{ type: "image", url: OEMBED.thumbnail_url }, { type: "video", url: CANONICAL }],
      meta: { kind: "video", name: "Bean Lab", handle: "beanlab" },
    });
  });

test("a photo post keeps its kind", async () => {
  const link = `https://www.tiktok.com/@beanlab/photo/${ID}`;
  expect((await readPlugin(tiktok, link, page(link)))?.meta).toMatchObject({ kind: "photo" });
});

test("a foreign link is passed without a request", async () => {
  fetched.length = 0;
  for (const link of ["https://example.com/@a/video/1", "https://www.tiktok.com/@beanlab", "https://tiktok.com.evil.test/@a/video/1"]) {
    expect(tiktok.match?.(new URL(link))).toBeFalsy();
    expect(await readPlugin(tiktok, link, page(link))).toBeUndefined();
  }
  expect(fetched).toEqual([]);
});

test("the page fills in when the API fails", async () => {
  apiDown = true;
  const item = await readPlugin(tiktok, CANONICAL, page(CANONICAL));
  apiDown = false;
  expect(item).toMatchObject({ externalId: ID, url: CANONICAL, text: "Bean Lab on TikTok", attachments: [{ url: "https://p16.tiktokcdn.com/og.jpeg" }, { type: "video", url: CANONICAL }], meta: { handle: "beanlab" } });
});

test("render escapes hostile text and links hashtags", async () => {
  const item = (await readPlugin(tiktok, CANONICAL, page(CANONICAL)))!;
  const b = { ...item, id: "tiktok:1", accountId: "tiktok", plugin: "tiktok", savedAt: "", attachments: item.attachments!, meta: { ...item.meta, name: `<img src=x onerror=alert(1)>` }, text: `<img src=x onerror=alert(1)> #tag`, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(tiktok, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(tiktok, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain(`href="https://www.tiktok.com/tag/tag"`);
  }
});
