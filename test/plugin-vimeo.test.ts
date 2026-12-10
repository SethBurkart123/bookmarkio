import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import vimeo from "../plugins/vimeo";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic oEmbed in Vimeo's shape; content invented.
const OEMBED = { type: "video", version: "1.0", provider_name: "Vimeo", title: "Paper Boats at Dusk", author_name: "Harbour Films", author_url: "https://vimeo.com/harbourfilms", width: 1280, height: 720, duration: 3725, description: "Folding and floating.", thumbnail_url: "https://i.vimeocdn.com/video/123-abc-d_1280", thumbnail_width: 1280, thumbnail_height: 720, upload_date: "2021-04-05 10:20:30", video_id: 123456789, uri: "/videos/123456789" };

const realFetch = globalThis.fetch;
const requested: string[] = [];
let apiDown = false;
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return apiDown ? new Response("404 Not Found", { status: 404 }) : Response.json(OEMBED);
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "Vimeo", description: "Page description", image: "https://i.vimeocdn.com/og.jpg" });
const item = (link: string) => readPlugin(vimeo, link, page(link));

for (const link of ["https://vimeo.com/123456789", "https://www.vimeo.com/channels/staffpicks/123456789", "https://player.vimeo.com/video/123456789"])
  test(`claims ${link}`, async () => {
    expect(await item(link)).toMatchObject({
      externalId: "123456789",
      url: "https://vimeo.com/123456789",
      title: OEMBED.title,
      text: OEMBED.description,
      author: "Harbour Films",
      createdAt: "2021-04-05T10:20:30.000Z",
      attachments: [{ type: "image", url: OEMBED.thumbnail_url }, { type: "video", url: "https://vimeo.com/123456789" }],
      meta: { authorUrl: OEMBED.author_url, duration: 3725 },
    });
  });

test("an unlisted video keeps its hash", async () => {
  for (const link of ["https://vimeo.com/123456789/abc123def", "https://player.vimeo.com/video/123456789?h=abc123def"]) {
    requested.length = 0;
    expect(await item(link)).toMatchObject({ externalId: "123456789", url: "https://vimeo.com/123456789/abc123def" });
    expect(requested[0]).toContain(encodeURIComponent("https://vimeo.com/123456789/abc123def"));
  }
});

test("a foreign link is passed without a request", async () => {
  requested.length = 0;
  for (const link of ["https://example.com/123456789", "https://vimeo.com/staffpicks", "https://vimeo.com/channels/staffpicks", "https://vimeo.com.evil.test/123456789"]) {
    expect(vimeo.match?.(new URL(link))).toBeFalsy();
    expect(await item(link)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("the page fills in when the API fails", async () => {
  apiDown = true;
  const got = await item("https://vimeo.com/123456789");
  apiDown = false;
  expect(got).toMatchObject({ externalId: "123456789", title: "Page title", text: "Page description", attachments: [{ url: "https://i.vimeocdn.com/og.jpg" }, { type: "video", url: "https://vimeo.com/123456789" }] });
});

test("render escapes hostile text and shows the duration", async () => {
  const got = (await item("https://vimeo.com/123456789"))!;
  const hostile = `<img src=x onerror=alert(1)>`;
  const b = { ...got, id: "vimeo:1", accountId: "vimeo", plugin: "vimeo", savedAt: "", title: hostile, author: hostile, text: hostile, attachments: got.attachments!, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(vimeo, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(vimeo, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("1:02:05");
  }
});
