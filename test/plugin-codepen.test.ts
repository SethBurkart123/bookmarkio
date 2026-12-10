import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import codepen, { type Meta } from "../plugins/codepen";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape of codepen.io/api/oembed; content invented.
const OEMBED = { title: "Spinning Teacup", author_name: "Ada Example", author_url: "https://codepen.io/ada", thumbnail_url: "https://shots.codepen.io/ada/pen/AbCd12-512.jpg" };

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = () => Response.json(OEMBED);
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer();
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "CodePen", description: "Page description" };
const claim = (href: string) => readPlugin(codepen, href, page);
const PEN = "https://codepen.io/ada/pen/AbCd12";

test.each(["https://codepen.io/ada/pen/AbCd12", "https://codepen.io/ada/full/AbCd12", "https://www.codepen.io/ada/details/AbCd12?x=1"])("%s is pen AbCd12", async (href) => {
  const item = (await claim(href))!;
  expect(requested.at(-1)).toBe(`https://codepen.io/api/oembed?format=json&url=${encodeURIComponent(PEN)}`);
  expect(item).toMatchObject({ externalId: "AbCd12", url: PEN, title: "Spinning Teacup", author: "Ada Example", attachments: [{ type: "image", url: OEMBED.thumbnail_url }] });
  expect(item.meta).toEqual({ name: "Ada Example", authorUrl: "https://codepen.io/ada", handle: "ada" } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/ada/pen/AbCd12", "https://codepen.io/ada", "https://codepen.io/trending", "https://notcodepen.io/ada/pen/AbCd12"]) {
    expect(codepen.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing API falls back to the page", async () => {
  for (const fail of [() => new Response("busy", { status: 503 }), () => { throw new Error("offline"); }, () => new Response("<!DOCTYPE html>")]) {
    answer = fail;
    expect(await claim(PEN)).toMatchObject({ externalId: "AbCd12", url: PEN, title: "Page title", text: "Page description" });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { name: hostile, handle: hostile };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "codepen", externalId: "1", url: PEN, title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(codepen, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(codepen, b, mode);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
