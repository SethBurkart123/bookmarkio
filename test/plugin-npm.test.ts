import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import npm, { type Meta } from "../plugins/npm";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shapes copied from registry.npmjs.org/<name> and api.npmjs.org/downloads; content invented.
const packument = (name: string) => ({
  name,
  "dist-tags": { latest: "2.1.0", next: "3.0.0-beta.1" },
  time: { "2.1.0": "2025-03-04T05:06:07.000Z" },
  readme: [
    '<p align="center"><img src="logo.svg"></p>',
    "",
    "[![build](https://ci.example/badge.svg)](https://ci.example) [![npm](https://img.example/v.svg)](https://npm.example)",
    "",
    "# Teacup",
    "",
    "**Folds** teacups, see [the docs](https://docs.example) \\& more.",
    "",
    "```js",
    "fold(cup);",
    "```",
  ].join("\n"),
  versions: {
    "2.1.0": {
      name,
      version: "2.1.0",
      description: "Fold teacups fast",
      license: "MIT",
      keywords: ["teacup", "fold"],
      author: "Ada Example <ada@example.com> (https://ada.example)",
      repository: { type: "git", url: "git+https://github.com/example/teacup.git" },
      homepage: "https://github.com/example/teacup#readme",
    },
  },
});

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL): Response =>
  url.hostname === "api.npmjs.org"
    ? Response.json({ downloads: 123456, start: "2025-03-01", end: "2025-03-07", package: "x" })
    : Response.json(packument(decodeURIComponent(url.pathname.slice(1))));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "npm", description: "Page description" };
const claim = (href: string) => readPlugin(npm, href, page);

test.each([
  ["https://www.npmjs.com/package/teacup", "teacup", "https://registry.npmjs.org/teacup"],
  ["https://npmjs.com/package/teacup/v/1.0.0", "teacup", "https://registry.npmjs.org/teacup"],
  ["https://www.npmjs.com/package/@cups/teacup", "@cups/teacup", "https://registry.npmjs.org/@cups%2fteacup"],
  ["https://www.npmjs.com/package/@cups/teacup/v/2.0.0-rc.1", "@cups/teacup", "https://registry.npmjs.org/@cups%2fteacup"],
])("%s is package %s", async (href, name, registry) => {
  requested.length = 0;
  const item = (await claim(href))!;
  expect(requested.sort()).toEqual([`https://api.npmjs.org/downloads/point/last-week/${name}`, registry]);
  expect(item).toMatchObject({ externalId: name, url: `https://www.npmjs.com/package/${name}`, title: name, author: "Ada Example", createdAt: "2025-03-04T05:06:07.000Z" });
  expect(item.text).toContain("Folds teacups, see the docs & more.");
  expect(item.meta).toMatchObject({
    name,
    version: "2.1.0",
    description: "Fold teacups fast",
    license: "MIT",
    downloads: 123456,
    repository: "https://github.com/example/teacup",
    homepage: "https://github.com/example/teacup#readme",
    tags: ["teacup", "fold"],
  } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/package/teacup", "https://www.npmjs.com/search?q=teacup", "https://www.npmjs.com/~ada", "https://notnpmjs.com/package/teacup"]) {
    expect(npm.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing API falls back to the page", async () => {
  for (const fail of [() => Response.json({ error: "Not found" }, { status: 404 }), () => { throw new Error("offline"); }]) {
    answer = fail;
    expect(await claim("https://www.npmjs.com/package/teacup/v/1.0.0")).toMatchObject({ externalId: "teacup", url: "https://www.npmjs.com/package/teacup", title: "teacup", meta: { description: "Page description" } });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { name: hostile, version: hostile, description: hostile, license: hostile, tags: [hostile], readme: [{ text: hostile }, { code: true, text: hostile }] };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "npm", externalId: "1", url: "https://www.npmjs.com/package/x", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(npm, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(npm, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
