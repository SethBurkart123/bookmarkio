import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import pypi, { type Meta } from "../plugins/pypi";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from pypi.org/pypi/<name>/json; content invented.
const project = {
  info: {
    name: "Tea_Cup",
    version: "2.1.0",
    summary: "Fold teacups fast",
    license: "Apache-2.0",
    license_expression: null,
    keywords: null,
    author: null,
    author_email: "Ada Example <ada@example.com>, Bo Sample <bo@example.com>",
    classifiers: ["Development Status :: 5 - Production/Stable", "License :: OSI Approved :: Apache Software License", "Topic :: Home :: Kitchen", "Topic :: Utilities"],
    home_page: null,
    project_urls: { Documentation: "https://teacup.example", Source: "https://github.com/example/teacup" },
    description: "# Tea Cup\n\n[![v](https://img.example/v.svg)](https://pypi.example)\n\n**Folds** teacups.\n\n```console\n$ pip install tea-cup\n```\n",
    description_content_type: "text/markdown",
    downloads: { last_day: -1, last_month: -1, last_week: -1 },
  },
  urls: [{ filename: "tea_cup-2.1.0.tar.gz", upload_time_iso_8601: "2025-03-04T05:06:07.123456Z" }],
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (): Response => Response.json(project);
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer();
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "PyPI", description: "Page description" };
const claim = (href: string) => readPlugin(pypi, href, page);

test.each(["https://pypi.org/project/tea-cup/", "https://pypi.org/project/Tea_Cup", "https://www.pypi.org/project/tea.cup/1.0.0/"])("%s is tea-cup", async (href) => {
  requested.length = 0;
  const item = (await claim(href))!;
  expect(requested).toEqual(["https://pypi.org/pypi/tea-cup/json"]);
  expect(item).toMatchObject({ externalId: "tea-cup", url: "https://pypi.org/project/tea-cup/", title: "Tea_Cup", author: "Ada Example", createdAt: "2025-03-04T05:06:07.123456Z" });
  expect(item.text).toContain("Folds teacups.");
  expect(item.meta).toMatchObject({
    name: "Tea_Cup",
    version: "2.1.0",
    description: "Fold teacups fast",
    license: "Apache-2.0",
    repository: "https://github.com/example/teacup",
    homepage: undefined,
    tags: ["Kitchen", "Utilities"],
  } satisfies Meta);
});

test("other links pass without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/project/tea-cup/", "https://pypi.org/search/?q=tea", "https://pypi.org/user/ada/", "https://test.pypi.org/project/tea-cup/"]) {
    expect(pypi.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("a failing API falls back to the page", async () => {
  for (const fail of [() => Response.json({ message: "Not Found" }, { status: 404 }), () => { throw new Error("offline"); }]) {
    answer = fail;
    expect(await claim("https://pypi.org/project/Tea_Cup/1.0.0/")).toMatchObject({ externalId: "tea-cup", url: "https://pypi.org/project/tea-cup/", title: "tea-cup", meta: { description: "Page description" } });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { name: hostile, version: hostile, description: hostile, license: hostile, tags: [hostile], readme: [{ text: hostile }, { code: true, text: hostile }] };
  const b: Bookmark<Meta> = { id: "a:1", accountId: "a", plugin: "pypi", externalId: "1", url: "https://pypi.org/project/x/", title: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(pypi, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(pypi, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
