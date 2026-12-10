import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import arxiv, { type Meta } from "../plugins/arxiv";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from export.arxiv.org/api/query; content invented.
const FEED = (id: string) => `<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv Query: id_list=${id}</title>
  <entry>
    <id>http://arxiv.org/abs/${id}v3</id>
    <title>Folding Teacups in
      $O(n \\log n)$ &amp; Less</title>
    <updated>2024-02-01T10:00:00Z</updated>
    <summary>  We fold teacups. Faster than &lt;before&gt;.
</summary>
    <category term="cs.DS" scheme="http://arxiv.org/schemas/atom"/>
    <category term="cs.CG" scheme="http://arxiv.org/schemas/atom"/>
    <published>2024-01-02T09:00:00Z</published>
    <arxiv:comment>12 pages</arxiv:comment>
    <arxiv:primary_category term="cs.CG"/>
    <arxiv:journal_ref>J. Teacups 1:1-12, 2024</arxiv:journal_ref>
    <author><name>Ada Example</name></author>
    <author><name>Bo Sample</name></author>
    <author><name>Cy Placeholder</name></author>
    <author><name>Di Invented</name></author>
    <arxiv:doi>10.1234/teacups.1</arxiv:doi>
  </entry>
</feed>`;

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL) => new Response(FEED(url.searchParams.get("id_list")!));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "arXiv", description: "Page description" };
const claim = (href: string) => readPlugin(arxiv, href, page);

test.each([
  ["https://arxiv.org/abs/2401.01234", "2401.01234"],
  ["https://arxiv.org/abs/2401.01234v2", "2401.01234"],
  ["https://arxiv.org/pdf/2401.01234v2.pdf", "2401.01234"],
  ["https://www.arxiv.org/html/2401.01234v1", "2401.01234"],
  ["https://arxiv.org/abs/cs/0101001", "cs/0101001"],
  ["https://arxiv.org/pdf/math.AG/0101001v4", "math.AG/0101001"],
  ["https://www.alphaxiv.org/abs/2401.01234", "2401.01234"],
  ["https://alphaxiv.org/overview/2401.01234v2", "2401.01234"],
  ["https://huggingface.co/papers/2401.01234", "2401.01234"],
])("%s is paper %s", async (href, id) => {
  const item = (await claim(href))!;
  expect(item.externalId).toBe(id);
  expect(item.url).toBe(`https://arxiv.org/abs/${id}`);
  expect(requested.at(-1)).toBe(`https://export.arxiv.org/api/query?id_list=${id}`);
  expect(item.title).toBe("Folding Teacups in $O(n \\log n)$ & Less");
  expect(item.author).toBe("Ada Example");
  expect(item.createdAt).toBe("2024-01-02T09:00:00Z");
  expect(item.text).toContain("Bo Sample");
  expect(item.text).toContain("We fold teacups. Faster than <before>.");
  expect(item.meta).toEqual({
    authors: ["Ada Example", "Bo Sample", "Cy Placeholder", "Di Invented"],
    abstract: "We fold teacups. Faster than <before>.",
    categories: ["cs.CG", "cs.DS"],
    version: 3,
    updatedAt: "2024-02-01T10:00:00Z",
    comment: "12 pages",
    journal: "J. Teacups 1:1-12, 2024",
    doi: "10.1234/teacups.1",
  } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/abs/2401.01234", "https://arxiv.org/list/cs.AI/recent", "https://huggingface.co/meta-llama", "https://notarxiv.org/abs/2401.01234"]) {
    expect(arxiv.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing or empty API falls back to the page", async () => {
  for (const fail of [() => new Response("busy", { status: 503 }), () => { throw new Error("offline"); }, () => new Response("<feed></feed>")]) {
    answer = fail;
    expect(await claim("https://arxiv.org/abs/2401.01234v2")).toMatchObject({ externalId: "2401.01234", url: "https://arxiv.org/abs/2401.01234", title: "Page title", text: "Page description" });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { authors: [hostile], abstract: hostile, categories: [hostile], comment: hostile, doi: hostile };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "arxiv", externalId: "1", url: "https://arxiv.org/abs/1", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(arxiv, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(arxiv, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
