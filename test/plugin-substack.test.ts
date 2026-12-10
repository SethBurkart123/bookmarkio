import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import substack, { type Meta } from "../plugins/substack";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from <publication>/api/v1/posts/<slug> and substack.com/api/v1/posts/by-id/<id>; content invented.
const POST = {
  id: 101, slug: "on-teacups", canonical_url: "https://www.teacups.example/p/on-teacups", publication_id: 7,
  title: "On Teacups", subtitle: "Why they fold", post_date: "2026-01-02T09:00:00.000Z", audience: "only_paid",
  cover_image: "https://substack-post-media.s3.amazonaws.com/public/images/cover.png", wordcount: 1200, reaction_count: 42, comment_count: 7,
  publishedBylines: [{ id: 1, name: "Ada Example", photo_url: "https://substackcdn.com/ada.png",
    publicationUsers: [{ publication_id: 7, publication: { id: 7, name: "Teacup Weekly", logo_url: "https://substackcdn.com/logo.png" } }] }],
  body_html: `<p>First &amp; <a href="https://example.com/x">linked</a>.</p><h2>Part two</h2><ul><li><p>one</p></li></ul>`
    + `<div class="captioned-image-container"><figure><a class="image-link" href="https://substackcdn.com/full.png"><div class="image2-inset"><picture><source srcset="x 1w"><img src="https://substackcdn.com/body.png" alt="A cup" width="300" height="200"></picture></div></a><figcaption>A cup</figcaption></figure></div>`
    + `<div class="subscription-widget-wrap"><div class="subscription-widget"><p>Subscribe now</p><form><input type="email"></form></div></div>`
    + `<pre><code>fold(cup)</code></pre><blockquote><p>Quoted</p></blockquote>`,
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL): Response => Response.json(url.pathname.includes("/by-id/") ? { post: POST, publication: { name: "Teacup Weekly" } } : POST);
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "https://teacups.substack.com/p/on-teacups", title: "Page title", siteName: "Teacup Weekly", description: "Page description", image: "https://substackcdn.com/og.png" };
const claim = (href: string, p = page) => readPlugin(substack, href, p);

test.each([
  ["https://teacups.substack.com/p/on-teacups?utm_source=x", "https://teacups.substack.com/api/v1/posts/on-teacups"],
  ["https://www.teacups.example/p/on-teacups", "https://www.teacups.example/api/v1/posts/on-teacups"],
  ["https://open.substack.com/pub/teacups/p/on-teacups", "https://teacups.substack.com/api/v1/posts/on-teacups"],
  ["https://substack.com/@ada/p-101", "https://substack.com/api/v1/posts/by-id/101"],
  ["https://substack.com/home/post/p-101", "https://substack.com/api/v1/posts/by-id/101"],
])("%s reads %s", async (href, api) => {
  const item = (await claim(href))!;
  expect(requested.at(-1)).toBe(api);
  expect(item).toMatchObject({ externalId: POST.canonical_url, url: POST.canonical_url, title: "On Teacups", author: "Ada Example", createdAt: POST.post_date });
  expect(item.text).toBe("Why they fold\n\nFirst & linked.\n\nPart two\n\none\n\nA cup\n\nfold(cup)\n\nQuoted");
  expect(item.attachments).toMatchObject([{ type: "image", url: POST.cover_image }, { type: "image", url: "https://substackcdn.com/body.png" }]);
  const m = item.meta as Meta;
  expect(m).toMatchObject({ publication: { name: "Teacup Weekly", url: "https://www.teacups.example" }, author: { name: "Ada Example", avatar: "https://substackcdn.com/ada.png" },
    subtitle: "Why they fold", cover: POST.cover_image, words: 1200, likes: 42, comments: 7, paid: true });
  const b: Bookmark<Meta> = { ...item, id: "substack:101", accountId: "substack", plugin: "substack", savedAt: "", attachments: item.attachments!, meta: item.meta!, collections: [], tags: [] };
  b.attachments[1]!.path = "saved/body.png";
  const detail = renderHtml(substack, b, "detail");
  expect(detail).toContain('<img src="/media/saved/body.png" alt="A cup"');
  expect(detail).not.toContain("Subscribe");
});

test("match handles Substack hosts while probe handles custom domains with /p/<slug>", async () => {
  requested.length = 0;
  expect(substack.match?.(new URL("https://teacups.substack.com/p/on-teacups"))).toBeTruthy();
  expect(substack.match?.(new URL("https://blog.example/p/hello"))).toBeFalsy();
  expect(await claim("https://blog.example/p/hello", { url: "https://blog.example/p/hello", title: "blog.example", siteName: "blog.example" })).toBeDefined();
  expect(requested).toEqual(["https://blog.example/api/v1/posts/hello"]);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/about", "https://teacups.substack.com/", "https://substack.com/@ada", "https://example.com/p/a/b"]) {
    expect(substack.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing API falls back to the page on Substack, and passes elsewhere", async () => {
  for (const fail of [() => new Response("busy", { status: 503 }), () => { throw new Error("offline"); }, () => Response.json({ id: 1, uri: "not a post" })]) {
    answer = fail;
    expect(await claim("https://teacups.substack.com/p/on-teacups")).toMatchObject({ externalId: page.url, title: "Page title", text: "Page description" });
    expect(await claim("https://blog.example/p/hello", { url: "https://blog.example/p/hello", title: "blog.example", siteName: "blog.example" })).toBeUndefined();
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { publication: { name: hostile, url: "https://x.substack.com" }, author: { name: hostile }, subtitle: hostile, paid: true, body: [hostile, { tag: "p", kids: [hostile] }] };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "substack", externalId: "1", url: "https://x.substack.com/p/1", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(substack, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(substack, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
