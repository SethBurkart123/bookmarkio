import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import pubmed, { type Meta } from "../plugins/pubmed";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from eutils esummary (retmode=json); content invented.
const SUMMARY = (id: string) => ({
  result: {
    uids: [id],
    [id]: {
      uid: id,
      pubdate: "2021 Mar 4",
      title: "Folding teacups <img src=x onerror=alert(1)>",
      fulljournalname: "Journal of Teacups",
      authors: [{ name: "Example A" }, { name: "Sample B" }],
      articleids: [{ idtype: "pubmed", value: id }, { idtype: "doi", value: "10.1234/teacups.1" }],
    },
  },
});

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL) => Response.json(SUMMARY(url.searchParams.get("id")!));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "PubMed", description: "Page description" };

test("builds the article from the summary", async () => {
  expect(pubmed.match?.(new URL("https://pubmed.ncbi.nlm.nih.gov/12345678/"))).toBeTruthy();
  const item = await readPlugin(pubmed, "https://pubmed.ncbi.nlm.nih.gov/12345678/", page);
  expect(item?.externalId).toBe("12345678");
  expect(item?.url).toBe("https://pubmed.ncbi.nlm.nih.gov/12345678/");
  expect(item?.author).toBe("Example A");
  expect(item?.meta as Meta).toEqual({ authors: ["Example A", "Sample B"], journal: "Journal of Teacups", year: "2021", doi: "10.1234/teacups.1" });
});

test("ignores foreign links without a request", async () => {
  requested.length = 0;
  expect(pubmed.match?.(new URL("https://example.com/12345678/"))).toBeFalsy();
  expect(await readPlugin(pubmed, "https://example.com/12345678/", page)).toBeUndefined();
  expect(requested).toEqual([]);
});

test("falls back to the page when the API fails", async () => {
  answer = () => new Response("", { status: 503 });
  const item = await readPlugin(pubmed, "https://pubmed.ncbi.nlm.nih.gov/42/", page);
  expect(item).toMatchObject({ externalId: "42", title: "Page title", text: "Page description" });
});

test("render escapes hostile text", () => {
  const b: Bookmark<Meta> = { id: "pubmed:1", accountId: "pubmed", plugin: "pubmed", externalId: "1", title: "<img src=x onerror=alert(1)>", text: "", url: "https://pubmed.ncbi.nlm.nih.gov/1/", savedAt: "", attachments: [], meta: { authors: [] }, collections: [], tags: [] };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(pubmed, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(pubmed, b, mode);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
