import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import lobsters, { type Meta } from "../plugins/lobsters";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from lobste.rs/s/<id>.json; content invented.
const comment = (o: Record<string, unknown>) => ({ created_at: "2026-01-02T05:00:00.000-06:00", last_edited_at: null, is_deleted: false, is_moderated: false,
  score: 3, flags: 0, parent_comment: null, comment: "<p>x</p>", depth: 0, ...o });
const STORY = {
  short_id: "abc123", created_at: "2026-01-02T03:04:05.000-06:00", title: "A <img src=x onerror=alert(1)> tool", url: "https://www.example.com/post",
  score: 42, flags: 0, comment_count: 4, description: "", description_plain: "", submitter_user: "alice", user_is_author: false, tags: ["rust", "show"],
  short_id_url: "https://lobste.rs/s/abc123", comments_url: "https://lobste.rs/s/abc123/a_tool",
  comments: [
    comment({ short_id: "c1", commenting_user: "carol", comment_plain: "First\r\n\r\nSecond paragraph" }),
    comment({ short_id: "c2", commenting_user: "bob", comment_plain: "A reply", depth: 1, parent_comment: "c1" }),
    comment({ short_id: "c3", commenting_user: "dave", comment_plain: "Later reply", depth: 1, parent_comment: "c1" }),
    comment({ short_id: "c4", commenting_user: "erin", comment_plain: "", is_deleted: true }),
    comment({ short_id: "c5", commenting_user: "fay", comment_plain: "Another" }),
  ],
};

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: string) => (url === "https://lobste.rs/s/abc123.json" ? Response.json(STORY) : new Response("", { status: 404 }));
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(String(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "Lobsters", description: "Page text" });
const from = (href: string) => readPlugin(lobsters, href, page(href));

test("a story, with or without its slug: comments with their replies", async () => {
  for (const href of ["https://lobste.rs/s/abc123", "https://lobste.rs/s/abc123/a_tool", "https://lobste.rs/s/abc123/a_tool#c_c1"]) {
    const item = (await from(href))!;
    expect(item).toMatchObject({ externalId: "abc123", url: "https://lobste.rs/s/abc123", author: "alice", title: STORY.title });
    expect(item.meta).toMatchObject({ link: "https://www.example.com/post", score: 42, comments: 4, tags: ["rust", "show"] } satisfies Partial<Meta>);
    const top = (item.meta as Meta).top;
    expect(top.map((c) => [c.id, c.replies?.map((r) => r.id)])).toEqual([["c1", ["c2", "c3"]], ["c5", undefined]]);
    expect(top[0]!.text).toBe("First\n\nSecond paragraph");
    expect(item.text).toContain("A reply");
  }
});

test("foreign links are passed without a request; a failing API falls back to the page", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/s/abc123", "https://lobste.rs/t/rust", "https://lobste.rs/~alice", "https://lobste.rs/s/abc123/a/b"]) {
    expect(lobsters.match?.(new URL(href))).toBeFalsy();
    expect(await from(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
  answer = () => new Response("", { status: 503 });
  expect(await from("https://lobste.rs/s/zzz999")).toMatchObject({ externalId: "zzz999", title: "Page title", text: "Page text" });
  answer = () => Response.json(STORY);
});

test("render escapes hostile text", async () => {
  const item = (await from("https://lobste.rs/s/abc123"))!;
  const b: Bookmark<Meta> = { ...item, id: "a:abc123", accountId: "a", plugin: "lobsters", savedAt: "", attachments: [], meta: item.meta!, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(lobsters, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(lobsters, b, view);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    if (view === "detail") expect(out).toContain("Later reply");
    else expect(out).not.toContain("Later reply");
  }
});
