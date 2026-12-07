import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import crates, { type Meta } from "../plugins/crates";

// Shape copied from crates.io/api/v1/crates/<name>; content invented.
const BODY = {
  crate: { name: "teacup", description: "Folds teacups.", newest_version: "2.0.0-beta.1", max_stable_version: "1.4.0", downloads: 1234, updated_at: "2024-02-01T10:00:00Z", created_at: "2020-01-01T00:00:00Z", repository: "https://github.com/example/teacup", keywords: ["fold"], categories: ["kitchen"] },
  versions: [{ num: "2.0.0-beta.1", license: "MIT" }, { num: "1.4.0", license: "MIT OR Apache-2.0" }],
};

const realFetch = globalThis.fetch;
let calls = 0;
let fail = false;
globalThis.fetch = (async () => { calls++; return fail ? new Response("", { status: 503 }) : Response.json(BODY); }) as unknown as typeof fetch;
outbound.allowPrivate = true;
afterAll(() => { globalThis.fetch = realFetch; outbound.allowPrivate = false; });

const page: LinkMeta = { title: "teacup", description: "From the page" } as LinkMeta;

test("claims crate and version links", async () => {
  for (const link of ["https://crates.io/crates/teacup", "https://crates.io/crates/teacup/1.4.0"]) {
    const item = await crates.fromUrl!(new URL(link), page);
    expect(item?.externalId).toBe("teacup");
    expect(item?.url).toBe("https://crates.io/crates/teacup");
    const m = item?.meta as Meta;
    expect(m.version).toBe("1.4.0");
    expect(m.license).toBe("MIT OR Apache-2.0");
    expect(m.tags).toEqual(["fold", "kitchen"]);
  }
});

test("foreign host makes no request", async () => {
  calls = 0;
  expect(await crates.fromUrl!(new URL("https://example.com/crates/teacup"), page)).toBeUndefined();
  expect(calls).toBe(0);
});

test("falls back to the page when the API fails", async () => {
  fail = true;
  const item = await crates.fromUrl!(new URL("https://crates.io/crates/teacup"), page);
  fail = false;
  expect(item?.externalId).toBe("teacup");
  expect((item?.meta as Meta).description).toBe("From the page");
});

test("render escapes hostile text", () => {
  const b = { title: "<img src=x onerror=alert(1)>", meta: { tags: [] } } as unknown as Bookmark;
  expect(String(crates.render!(b))).not.toContain("<img");
});
