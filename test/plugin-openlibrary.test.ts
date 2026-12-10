import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import openlibrary, { type Meta } from "../plugins/openlibrary";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shapes copied from openlibrary.org/works/<id>.json and /authors/<id>.json; content invented.
const WORK = {
  title: "The Teacup Atlas", key: "/works/OL1W",
  authors: [{ author: { key: "/authors/OL9A" }, type: { key: "/type/author_role" } }],
  description: { type: "/type/text", value: "A map of every teacup." },
  covers: [-1, 42, 23, 42], subjects: ["Teacups", "Maps"], first_publish_date: "March 1999",
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let fail = false;
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  if (fail) return new Response("", { status: 503 });
  return Response.json(String(url).includes("/authors/") ? { name: "Ada Example" } : WORK);
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", siteName: "Open Library", title: "Page title", description: "Page description" };

test("work and edition links become books", async () => {
  for (const [href, id] of [["https://openlibrary.org/works/OL1W/The_Teacup_Atlas", "OL1W"], ["https://openlibrary.org/books/OL2M", "OL2M"]] as const) {
    expect(openlibrary.match?.(new URL(href))).toBeTruthy();
    const item = (await readPlugin(openlibrary, href, page))!;
    expect(item.externalId).toBe(id);
    expect(item.title).toBe("The Teacup Atlas");
    expect(item.author).toBe("Ada Example");
    expect(item.attachments).toMatchObject([
      { type: "image", url: "https://covers.openlibrary.org/b/id/42-M.jpg" },
      { type: "image", url: "https://covers.openlibrary.org/b/id/23-M.jpg" },
    ]);
    expect(item.meta).toEqual({ description: "A map of every teacup.", subjects: ["Teacups", "Maps"], year: "1999" } satisfies Meta);
  }
});

test("foreign links are declined without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/works/OL1W", "https://openlibrary.org/authors/OL9A"]) {
    expect(openlibrary.match?.(new URL(href))).toBeFalsy();
    expect(await readPlugin(openlibrary, href, page)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("falls back to the page when the API fails", async () => {
  fail = true;
  const item = (await readPlugin(openlibrary, "https://openlibrary.org/works/OL1W", page))!;
  fail = false;
  expect(item.title).toBe("Page title");
  expect(item.text).toBe("Page description");
});

test("render escapes hostile text", () => {
  const b: Bookmark<Meta> = { id: "openlibrary:1", accountId: "openlibrary", plugin: "openlibrary", externalId: "OL1W", title: `<img src=x onerror=alert(1)>`, text: "", url: "https://openlibrary.org/works/OL1W", savedAt: "", attachments: [], meta: { description: "", subjects: [] }, collections: [], tags: [] };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(openlibrary, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(openlibrary, b, mode);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x");
  }
});
