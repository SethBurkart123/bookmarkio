import { afterAll, expect, mock, test } from "bun:test";
import hn from "../plugins/hackernews";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic fixtures in the shape of hn.algolia.com/api/v1/items/N and hacker-news.firebaseio.com/v0/item/N.json.
const node = (o: Record<string, unknown>) => ({ author: null, created_at: "2026-01-02T03:04:05.000Z", title: null, url: null, text: null,
  points: null, story_id: 100, children: [], options: [], ...o });
const reply = node({ id: 103, type: "comment", author: "bob", text: "Agreed &amp; more" });
const algolia: Record<string, unknown> = {
  100: node({ id: 100, type: "story", author: "alice", title: "A <img src=x onerror=alert(1)> tool", url: "https://www.example.com/post", points: 42,
    children: [
      node({ id: 101, type: "comment", author: "carol", text: "First by id<p>See <a href=\"https:&#x2F;&#x2F;example.org&#x2F;a\" rel=\"nofollow\">https:&#x2F;&#x2F;example.org&#x2F;...</a>" }),
      node({ id: 102, type: "comment", author: "dave", text: "Ranked first<p><pre><code>  let x = 1;\n  x &lt; 2\n</code></pre>after", children: [reply] }),
      node({ id: 104, type: "comment", children: [node({ id: 105, author: "eve", text: "Below deleted parent" })] }),
      ...Array.from({ length: 8 }, (_, i) => node({ id: 110 + i, author: "reader", text: `Tail comment ${i}` })),
    ] }),
  101: node({ id: 101, type: "comment", author: "carol", text: "A saved comment", children: [reply] }),
};
const firebase: Record<string, unknown> = { 100: { id: 100, title: "A tool", descendants: 3, kids: [102, 101, 104] } };
const realFetch = globalThis.fetch;
const stub = mock(async (input: string | URL) => {
  const url = String(input);
  const id = url.match(/\/(\d+)(?:\.json)?$/)![1]!;
  const body = (url.includes("algolia") ? algolia : firebase)[id];
  return body ? Response.json(body) : new Response("", { status: 503 });
});
globalThis.fetch = stub as unknown as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "Hacker News", description: "Page text" });
const from = (href: string) => readPlugin(hn, href, page(href));

test("a story: ranked comments and replies, HN's HTML as text", async () => {
  const item = (await from("https://news.ycombinator.com/item?id=100"))!;
  expect(item).toMatchObject({ externalId: "100", url: "https://news.ycombinator.com/item?id=100", author: "alice", title: "A <img src=x onerror=alert(1)> tool" });
  expect(item.meta).toMatchObject({ type: "story", link: "https://www.example.com/post", points: 42, comments: 3 });
  const top = (item.meta as { top: { id: number; paragraphs: string[]; replies?: { author: string }[] }[] }).top;
  expect(top.map((c) => c.id)).toEqual([102, 101, 105, 110, 111, 112, 113, 114, 115, 116, 117]);
  expect(top[0]!.paragraphs).toEqual(["Ranked first", "  let x = 1;\n  x < 2", "after"]);
  expect(top[0]!.replies?.[0]?.author).toBe("bob");
  expect(top[1]!.paragraphs).toEqual(["First by id", "See https://example.org/a"]);
  expect(item.text).toContain("Tail comment 7");
  expect(item.text).toContain("Agreed & more");
});

test("a saved comment carries its story's title", async () => {
  const item = (await from("http://news.ycombinator.com/item?id=101&p=2"))!;
  expect(item).toMatchObject({ externalId: "101", url: "https://news.ycombinator.com/item?id=101", title: "A tool" });
  expect(item.meta).toMatchObject({ type: "comment", story: { id: 100, title: "A tool" }, paragraphs: ["A saved comment"] });
});

test("foreign links are passed without a request; a failing API falls back to the page", async () => {
  stub.mockClear();
  for (const href of ["https://example.com/item?id=1", "https://news.ycombinator.com/user?id=pg", "https://news.ycombinator.com/item?id=abc"]) {
    expect(hn.match?.(new URL(href))).toBeFalsy();
    expect(await from(href)).toBeUndefined();
  }
  expect(stub).not.toHaveBeenCalled();
  expect(await from("https://news.ycombinator.com/item?id=999")).toMatchObject({ externalId: "999", title: "Page title", text: "Page text" });
});

test("render escapes hostile text", async () => {
  const item = (await from("https://news.ycombinator.com/item?id=100"))!;
  const b = { ...item, id: "a:100", accountId: "a", plugin: "hackernews", savedAt: "", attachments: [], meta: item.meta!, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(hn, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(hn, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    if (view === "detail") expect(out).toContain("Tail comment 7");
    else expect(out).not.toContain("Tail comment 7");
  }
});

test("detail: comments past the first eight wait behind a disclosure, a legacy record's single reply still renders", async () => {
  const item = (await from("https://news.ycombinator.com/item?id=100"))!;
  const legacy = { id: 1, author: "old", createdAt: "2020-01-01T00:00:00Z", paragraphs: ["Old top"], reply: { id: 2, author: "kid", createdAt: "2020-01-01T00:00:00Z", paragraphs: ["Old reply"] } };
  const b = { ...item, id: "a:100", accountId: "a", plugin: "hackernews", savedAt: "", attachments: [], collections: [], tags: [], meta: { ...item.meta!, top: [...(item.meta!.top as unknown[]), legacy] } } as Bookmark;
  const out = renderHtml(hn, b, "detail");
  expect(out).toContain("<span>4 more comments</span>"); // 12 top-level comments, 8 shown
  expect(out.match(/class="thread-toggle" aria-expanded="true"/g)).toHaveLength(2);
  expect(out).toContain("Old reply");
});
