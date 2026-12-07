import { expect, test } from "bun:test";

// The module reads the address on import; a bare one is enough here.
Object.assign(globalThis, { location: { search: "", pathname: "/" }, history: { state: null, replaceState() {} } });
const { parse, serialize } = await import("../ui/url.ts");

test("the address round-trips every piece of navigation state", () => {
  const nav = {
    filters: [{ plugin: "x", collection: "Likes/2024" }, { tag: "cat" }, { plugin: "youtube", author: "Some Channel" }, { plugin: "web" }],
    q: "rust & go",
    sort: { sort: "title" as const, dir: "asc" as const },
    post: "x:123",
    page: "p1",
    view: "grid" as const,
    settings: "",
  };
  const search = serialize(nav);
  expect(search).toBe("?scope=x%2FLikes%2F2024&tag=cat&author=youtube%2FSome+Channel&scope=web&q=rust+%26+go&sort=title&dir=asc&post=x%3A123&page=p1&view=grid&settings=");
  expect(parse(search)).toEqual(nav);
  expect(serialize(parse(""))).toBe("");
});

test("the filter chips' fields round-trip too", () => {
  const filters = [{ plugin: "x", not: true }, { tag: "ai", not: true }, { authorHas: "ada" }, { posted: "2026-01-01.." }, { saved: "..2026-02-01" }, { media: "video" as const }];
  const search = serialize({ filters, q: "", sort: {} });
  expect(search).toBe("?notScope=x&notTag=ai&authorHas=ada&posted=2026-01-01..&saved=..2026-02-01&media=video");
  expect(parse(search).filters).toEqual(filters);
});
