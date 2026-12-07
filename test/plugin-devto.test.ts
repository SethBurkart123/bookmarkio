import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import devto, { blocks, type Meta } from "../plugins/devto";

// Shape copied from dev.to/api/articles/<user>/<slug>; content invented.
const ARTICLE = {
  type_of: "article", id: 1, title: "Folding <img src=x onerror=alert(1)> teacups", description: "A short tour.",
  cover_image: "https://media2.dev.to/cover.png", tags: ["rust", "teacups"], public_reactions_count: 1234, comments_count: 5,
  reading_time_minutes: 4, published_at: "2026-01-02T03:04:05Z", path: "/ada_example/folding-teacups-1abc",
  body_markdown: "Intro with **bold** and [a link](https://example.com).\n\n## Setup\n\n{% embed https://example.com %}\n\n```rust\nfn main() {}\n```\n\n- one\n- two",
  user: { name: "Ada Example", username: "ada_example", profile_image_90: "https://media2.dev.to/ada.png" },
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: string) => (url.endsWith("/ada_example/folding-teacups-1abc") ? Response.json(ARTICLE) : new Response("", { status: 404 }));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(String(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
  outbound.allowPrivate = false;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "DEV", description: "Page text", image: "https://example.com/og.png" });
const from = (href: string) => devto.fromUrl(new URL(href), page(href));

test("markdown becomes paragraphs, headings and code; liquid tags and markup drop", () => {
  expect(blocks(ARTICLE.body_markdown)).toEqual([
    { tag: "p", text: "Intro with bold and a link." },
    { tag: "h", text: "Setup" },
    { tag: "pre", text: "fn main() {}" },
    { tag: "p", text: "one" },
    { tag: "p", text: "two" },
  ]);
  expect(blocks("| a | b |\n|---|---|\n| 1 | 2 |\nsnake_case_name *x*")).toEqual([
    { tag: "pre", text: "| a | b |\n| 1 | 2 |" },
    { tag: "p", text: "snake_case_name x" },
  ]);
});

test("an article: canonical id, counts, tags, body as searchable text", async () => {
  const item = (await from("https://dev.to/Ada_Example/folding-teacups-1abc?utm_source=x#comments"))!;
  expect(item).toMatchObject({ externalId: "ada_example/folding-teacups-1abc", url: "https://dev.to/ada_example/folding-teacups-1abc",
    author: "Ada Example", createdAt: "2026-01-02T03:04:05Z", attachments: [{ type: "image", url: "https://media2.dev.to/cover.png" }] });
  expect(item.meta).toMatchObject({ user: "ada_example", tags: ["rust", "teacups"], reactions: 1234, comments: 5, minutes: 4 } satisfies Partial<Meta>);
  expect(item.text).toContain("fn main() {}");
});

test("foreign links and site pages are passed without a request; a failing API falls back to the page", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/a/b", "https://dev.to/ada_example", "https://dev.to/t/rust", "https://dev.to/ada_example/comments", "https://dev.to/a/b/c"])
    expect(await from(href)).toBeUndefined();
  expect(requested).toEqual([]);
  answer = () => new Response("", { status: 429 });
  expect(await from("https://dev.to/ada_example/folding-teacups-1abc")).toMatchObject({ title: "Page title", text: "Page text", attachments: [{ url: "https://example.com/og.png" }] });
  answer = () => Response.json(ARTICLE);
});

test("render escapes hostile text", async () => {
  const item = (await from("https://dev.to/ada_example/folding-teacups-1abc"))!;
  const b = { ...item, id: "a:1", accountId: "a", plugin: "devto", savedAt: "", attachments: item.attachments!, meta: item.meta!, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    const out = devto.render(b, view).value;
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  }
});
