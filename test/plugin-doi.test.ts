import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import doi, { type Meta } from "../plugins/doi";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from api.crossref.org/works/<doi>; content invented.
const WORK = {
  message: {
    title: ["Folding <i>Teacups</i>"],
    author: [{ given: "Ada", family: "Example" }, { name: "Teacup Consortium" }],
    "container-title": ["Journal of Teacups"],
    issued: { "date-parts": [[2021, 3, 4]] },
    type: "journal-article",
    "is-referenced-by-count": 42,
    abstract: "<jats:title>Abstract</jats:title><jats:p>We fold &lt;teacups&gt;.</jats:p>",
  },
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let ok = true;
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return ok ? Response.json(WORK) : new Response("", { status: 503 });
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = { url: "https://doi.org/10.1234/abc.5", siteName: "doi.org", title: "Fallback title", description: "Fallback text" } as LinkMeta;

test("builds the paper from doi.org and dx.doi.org links", async () => {
  for (const link of ["https://doi.org/10.1234/ABC.5", "https://dx.doi.org/10.1234/abc.5"]) {
    expect(doi.match?.(new URL(link))).toBeTruthy();
    const item = await readPlugin(doi, link, page);
    expect(item?.externalId).toBe("10.1234/abc.5");
    expect(item?.url).toBe("https://doi.org/10.1234/abc.5");
    expect(item?.title).toBe("Folding Teacups");
    const m = item?.meta as Meta;
    expect(m.authors).toEqual(["Ada Example", "Teacup Consortium"]);
    expect(m.abstract).toBe("We fold <teacups>.");
    expect([m.venue, m.year, m.type, m.citations]).toEqual(["Journal of Teacups", 2021, "journal article", 42]);
  }
});

test("ignores foreign hosts and arXiv DOIs without a request", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/10.1234/abc", "https://doi.org/10.48550/arXiv.2401.01234"]) {
    expect(doi.match?.(new URL(href))).toBeFalsy();
    expect(await readPlugin(doi, href, page)).toBeUndefined();
  }
  expect(requested).toEqual([]);
});

test("falls back to the page when the API fails", async () => {
  ok = false;
  const item = await readPlugin(doi, "https://doi.org/10.1234/abc.5", page);
  ok = true;
  expect(item?.title).toBe("Fallback title");
  expect((item?.meta as Meta).abstract).toBe("Fallback text");
});

test("render escapes hostile text", async () => {
  const item = (await readPlugin(doi, "https://doi.org/10.1234/abc.5", page))!;
  const b: Bookmark<Meta> = { ...item, id: "doi:1", accountId: "doi", plugin: "doi", savedAt: "", attachments: [], meta: item.meta!, collections: [], tags: [], title: `<img src=x onerror="alert(1)">` };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(doi, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(doi, b, mode);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
