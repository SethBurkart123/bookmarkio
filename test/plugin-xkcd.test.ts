import { afterAll, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import xkcd, { type Meta } from "../plugins/xkcd";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from xkcd.com/<n>/info.0.json; content invented.
const COMIC = (num: number) => ({
  month: "3", num, link: "", year: "2024", news: "", safe_title: "Teacups", transcript: "[[A teacup folds.]]",
  alt: "Folding is hard.", img: `https://imgs.xkcd.com/comics/teacups_${num}.png`, title: "Teacups", day: "7",
});

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL) => Response.json(COMIC(Number(url.pathname.split("/")[1])));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "xkcd", description: "Page description" };
const claim = (href: string) => readPlugin(xkcd, href, page);

test("claims comic links on both hosts", async () => {
  for (const href of ["https://xkcd.com/327/", "https://m.xkcd.com/327", "http://xkcd.com/327/"]) {
    const item = await claim(href);
    expect(item).toMatchObject({
      externalId: "327", url: "https://xkcd.com/327/", title: "Teacups", createdAt: "2024-03-07",
      text: "Folding is hard.\n\n[[A teacup folds.]]",
      attachments: [{ type: "image", url: "https://imgs.xkcd.com/comics/teacups_327.png" }],
      meta: { num: 327, alt: "Folding is hard.", date: "2024-03-07" } satisfies Meta,
    });
  }
});

test("foreign hosts and other paths are not claimed, without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/327/", "https://xkcd.com/", "https://xkcd.com/archive/", "https://what-if.xkcd.com/1/"]) {
    expect(xkcd.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing API falls back to the page", async () => {
  answer = () => new Response("", { status: 503 });
  expect(await claim("https://xkcd.com/1/")).toMatchObject({ externalId: "1", title: "Page title", text: "Page description", meta: { num: 1 } });
});

test("render escapes hostile text", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const meta: Meta = { num: 1, alt: hostile, date: "2024-03-07" };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "xkcd", externalId: "1", url: "https://xkcd.com/1/", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(xkcd, b, view).blocks.length).toBeGreaterThan(0);
    const { document } = parseHTML(renderHtml(xkcd, b, view));
    expect(document.documentElement.textContent).toContain(hostile);
    expect(document.querySelector("img")).toBeNull();
  }
});
