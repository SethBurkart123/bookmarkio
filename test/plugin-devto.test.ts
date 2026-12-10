import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import devto, { type Meta } from "../plugins/devto";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from dev.to/api/articles/<user>/<slug>; content invented.
const ARTICLE = {
  type_of: "article", id: 1, title: "Folding <img src=x onerror=alert(1)> teacups", description: "A short tour.",
  cover_image: "https://media2.dev.to/cover.png", tags: ["rust", "teacups"], public_reactions_count: 1234, comments_count: 5,
  reading_time_minutes: 4, published_at: "2026-01-02T03:04:05Z", path: "/ada_example/folding-teacups-1abc",
  body_html: '<p>Intro &nbsp; <strong>bold</strong>.</p><p>&nbsp;</p><figure><img src="https://media2.dev.to/detail.png" alt="Diagram"><figcaption>Details</figcaption></figure><pre><code>fn main() {}</code></pre>',
  body_markdown: "Intro with **bold** and [a link](https://example.com).\n\n## Setup\n\n{% embed https://example.com %}\n\n```rust\nfn main() {}\n```\n\n- one\n- two",
  user: { name: "Ada Example", username: "ada_example", profile_image_90: "https://media2.dev.to/ada.png" },
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
const comments = [{ id_code: "one", body_html: "<p>First comment</p>", user: { name: "First author" },
  children: [{ id_code: "two", body_html: "<p>A nested reply</p>", user: { name: "Second author" } }] }];
let answer = (url: string) => url.endsWith("/ada_example/folding-teacups-1abc")
  ? Response.json(ARTICLE) : url.endsWith("?a_id=1") ? Response.json(comments) : new Response("", { status: 404 });
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(String(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "DEV", description: "Page text", image: "https://example.com/og.png" });
const from = (href: string) => readPlugin(devto, href, page(href));

test("an article: canonical id, counts, tags, body as searchable text", async () => {
  const item = (await from("https://dev.to/Ada_Example/folding-teacups-1abc?utm_source=x#comments"))!;
  expect(requested).toContain("https://dev.to/api/comments?a_id=1");
  expect(item).toMatchObject({ externalId: "ada_example/folding-teacups-1abc", url: "https://dev.to/ada_example/folding-teacups-1abc",
    author: "Ada Example", createdAt: "2026-01-02T03:04:05Z", attachments: [{ type: "image", url: "https://media2.dev.to/cover.png" }, { type: "image", url: "https://media2.dev.to/detail.png" }] });
  expect(item.meta).toMatchObject({ user: "ada_example", tags: ["rust", "teacups"], reactions: 1234, comments: 5, minutes: 4 } satisfies Partial<Meta>);
  expect(item.text).toContain("fn main() {}");
  expect(item.text).toContain("A nested reply");
  const b: Bookmark<Meta> = { ...item, id: "a:1", accountId: "a", plugin: "devto", savedAt: "", attachments: item.attachments!, meta: item.meta!, collections: [], tags: [] };
  b.attachments[1]!.path = "saved/detail.png";
  expect(renderView(devto, b, "detail").blocks.length).toBeGreaterThan(0);
  const detail = renderHtml(devto, b, "detail");
  expect(detail).toContain('<img src="/media/saved/detail.png" alt="Diagram"');
  expect(detail).toContain("<strong>bold</strong>");
  expect(detail).toContain("<figcaption>Details</figcaption>");
  expect(detail).not.toContain("<p> </p>");
  expect(detail).toContain("First comment");
  expect(detail).toContain("A nested reply");
  expect(renderHtml(devto, b, "card")).not.toContain("A nested reply");
});

test("foreign links and site pages are passed without a request; a failing API falls back to the page", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/a/b", "https://dev.to/ada_example", "https://dev.to/t/rust", "https://dev.to/ada_example/comments", "https://dev.to/a/b/c"]) {
    expect(devto.match?.(new URL(href))).toBeFalsy();
    expect(await from(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
  answer = () => new Response("", { status: 429 });
  expect(await from("https://dev.to/ada_example/folding-teacups-1abc")).toMatchObject({ title: "Page title", text: "Page text", attachments: [{ url: "https://example.com/og.png" }] });
  answer = url => url.includes("/comments?") ? new Response("", { status: 503 }) : Response.json(ARTICLE);
});

test("render escapes hostile text", async () => {
  const item = (await from("https://dev.to/ada_example/folding-teacups-1abc"))!;
  const b: Bookmark<Meta> = { ...item, id: "a:1", accountId: "a", plugin: "devto", savedAt: "", attachments: item.attachments!, meta: item.meta!, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(devto, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(devto, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  }
});
