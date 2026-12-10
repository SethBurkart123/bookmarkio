import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import flickr from "../plugins/flickr";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic oEmbed in Flickr's shape; content invented.
const OEMBED = { type: "photo", title: "Harbour at dusk", author_name: "Sea Notes", author_url: "https://www.flickr.com/photos/seanotes/", width: 1024, height: 683, url: "https://live.staticflickr.com/1/123_abc_b.jpg", web_page: "https://www.flickr.com/photos/seanotes/123/", license: "Attribution License" };

const realFetch = globalThis.fetch;
const fetched: string[] = [];
let apiDown = false;
outbound.allowPrivate = true;
globalThis.fetch = (async (input: string | URL) => {
  fetched.push(String(input));
  return apiDown ? new Response("", { status: 500 }) : Response.json(OEMBED);
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Flickr", siteName: "Flickr", description: "A photo", image: "https://example.com/og.jpg" });

for (const link of ["https://www.flickr.com/photos/seanotes/123/in/feed", "https://flic.kr/p/abc"])
  test(`claims ${link}`, async () => {
    expect(flickr.match?.(new URL(link))).toBeTruthy();
    expect(await readPlugin(flickr, link, page(link))).toMatchObject({
      externalId: "123",
      url: OEMBED.web_page,
      title: OEMBED.title,
      author: OEMBED.author_name,
      attachments: [{ type: "image", url: OEMBED.url }],
      meta: { width: 1024, height: 683, license: OEMBED.license },
    });
  });

test("ignores foreign links without a request", async () => {
  const before = fetched.length;
  expect(flickr.match?.(new URL("https://example.com/photos/a/1"))).toBeFalsy();
  expect(await readPlugin(flickr, "https://example.com/photos/a/1", page("https://example.com/photos/a/1"))).toBeUndefined();
  expect(fetched.length).toBe(before);
});

test("falls back to the page when the API fails", async () => {
  apiDown = true;
  const link = "https://www.flickr.com/photos/seanotes/123";
  expect(await readPlugin(flickr, link, page(link))).toMatchObject({ externalId: link, title: "Flickr" });
  apiDown = false;
});

test("escapes hostile text", () => {
  const b: Bookmark = { id: "flickr:1", accountId: "flickr", plugin: "flickr", externalId: "1", url: OEMBED.web_page, title: "<img onerror=x>", text: "", author: "a", savedAt: "", attachments: [], meta: {}, collections: [], tags: [] };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(flickr, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(flickr, b, mode);
    expect(out).not.toContain("<img onerror");
    expect(out).toContain("&lt;img onerror");
  }
});
