import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import wikipedia from "../plugins/wikipedia";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic responses in the shape of the REST summary and the TextExtracts query.
const summary = {
  type: "standard", title: "Glass Harbor", namespace: { id: 0, text: "" }, titles: { canonical: "Glass_Harbor" },
  description: "Fictional port town", extract: "Short extract.",
  thumbnail: { source: "https://upload.wikimedia.org/thumb/harbor.jpg", width: 320, height: 213 },
  originalimage: { source: "https://upload.wikimedia.org/harbor.jpg", width: 1200, height: 800 },
  coordinates: { lat: 1.5, lon: 2.5 },
};
const extracts = { query: { pages: [{ title: "Glass Harbor", extract: "Glass Harbor is a town.\n\nIt has a lighthouse." }] } };

let requests: string[] = [];
let failing = false;
const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: URL) => {
  requests.push(String(input));
  if (failing) return new Response("busy", { status: 429 });
  return Response.json(String(input).includes("/page/summary/") ? summary : extracts);
}) as typeof globalThis.fetch);
afterEach(() => {
  requests = [];
  failing = false;
});
afterAll(() => fetch.mockRestore());

const page = (url: string): LinkMeta => ({ url, title: "Glass harbor - Wikipedia", siteName: "Wikipedia", description: "From the page", image: "https://upload.wikimedia.org/og.jpg" });
const claim = (href: string) => readPlugin(wikipedia, href, page(href));

test("every article form becomes the same canonical item", async () => {
  for (const href of [
    "https://en.wikipedia.org/wiki/Glass_Harbor",
    "https://en.m.wikipedia.org/wiki/glass_harbor#History",
    "https://en.wikipedia.org/w/index.php?title=Glass%20harbor&oldid=1",
  ]) {
    const item = await claim(href);
    expect(item).toMatchObject({
      externalId: "en:Glass_Harbor",
      url: "https://en.wikipedia.org/wiki/Glass_Harbor",
      title: "Glass Harbor",
      text: "Fictional port town\n\nGlass Harbor is a town.\n\nIt has a lighthouse.",
      attachments: [{ type: "image", url: "https://upload.wikimedia.org/harbor.jpg" }],
      meta: { lang: "en", description: "Fictional port town", disambiguation: false, coordinates: { lat: 1.5, lon: 2.5 } },
    });
  }
  expect(requests).toHaveLength(6);
});

test("other hosts and namespaces pass without a request", async () => {
  for (const href of ["https://example.com/wiki/Glass_Harbor", "https://www.wikipedia.org/", "https://en.wikipedia.org/wiki/Special:Random",
    "https://de.wikipedia.org/wiki/File:Harbor.jpg", "https://en.wikipedia.org/wiki/Talk:Glass_Harbor", "https://en.wikipedia.org/wiki/User_talk:Someone"]) {
    expect(wikipedia.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requests).toEqual([]);
});

test("an API failure falls back to the page", async () => {
  failing = true;
  expect(await claim("https://fr.wikipedia.org/wiki/Port_de_verre")).toMatchObject({
    externalId: "fr:Port_de_verre", url: "https://fr.wikipedia.org/wiki/Port_de_verre", title: "Glass harbor - Wikipedia", text: "From the page",
    attachments: [{ type: "image", url: "https://upload.wikimedia.org/og.jpg" }], meta: { lang: "fr", disambiguation: false },
  });
});

test("render escapes hostile text and cues disambiguation and language", () => {
  const b = {
    id: "w", accountId: "web", plugin: "wikipedia", savedAt: "", collections: [], tags: [], externalId: "x", url: "https://de.wikipedia.org/wiki/X",
    title: `<img src=x onerror=alert(1)>`, text: "", attachments: [],
    meta: { lang: "de", extract: `<script>alert(1)</script>`, disambiguation: true },
  } satisfies Bookmark;
  for (const view of ["card", "detail"] as const) {
    const v = renderView(wikipedia, b, view);
    expect(v.blocks.length).toBeGreaterThan(0);
    const out = renderHtml(wikipedia, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).not.toContain("<script>");
    expect(out).toContain("Disambiguation");
    expect(out).toContain(">DE</span>");
  }
});
