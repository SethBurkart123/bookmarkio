import { afterAll, expect, test } from "bun:test";
import type { Bookmark } from "../src/contracts";
import mastodon, { type Meta } from "../plugins/mastodon";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shape copied from GET /api/v1/statuses/:id on Mastodon 5.0; content invented.
const account = (acct: string, name: string) => ({ id: acct, username: acct.split("@")[0], acct, display_name: name,
  url: `https://example.social/@${acct}`, avatar_static: "https://files.example.social/a.png" });
const status = {
  id: "110", uri: "https://example.social/users/ada/statuses/110", url: "https://example.social/@ada/110",
  created_at: "2026-11-02T10:00:00.000Z", language: "en", sensitive: true, spoiler_text: "Spoilers",
  in_reply_to_account_id: "bob@other.example", mentions: [{ id: "bob@other.example", acct: "bob@other.example" }],
  content: '<p><span class="h-card"><a href="https://other.example/@bob" class="u-url mention">@<span>bob</span></a></span> Tea &amp; cake</p>'
    + '<p>See <a href="https://blog.example.org/a/long/path"><span class="invisible">https://</span><span class="ellipsis">blog.example.org/a/lo</span><span class="invisible">ng/path</span></a><br>Bye</p>'
    + '<p class="quote-inline">RE: <a href="https://other.example/@bob/9">link</a></p>',
  account: account("ada", "Ada"), replies_count: 2, reblogs_count: 5, favourites_count: 1200,
  media_attachments: [{ type: "image", url: "https://files.example.social/1.png", preview_url: "https://files.example.social/s1.png",
    description: "A teapot", meta: { original: { width: 800, height: 600 } } }],
  poll: { expired: true, voters_count: 4, votes_count: 4, options: [{ title: "Tea", votes_count: 3 }, { title: "Coffee", votes_count: 1 }] },
  card: null, reblog: null,
  quote: { state: "accepted", quoted_status: { id: "9", uri: "https://other.example/users/bob/statuses/9", url: "https://other.example/@bob/9",
    created_at: "2026-11-01T10:00:00.000Z", content: "<p>Quoted words</p>", account: account("bob@other.example", "Bob"), media_attachments: [] } },
};

const requested: string[] = [];
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    requested.push(path);
    if (path === "/api/v1/statuses/110") return Response.json(status);
    if (path === "/api/v1/statuses/111") return Response.json({ title: "Not Mastodon" });
    return new Response("gone", { status: 404 });
  },
});
afterAll(() => server.stop());
const base = `http://localhost:${server.port}`;
const claim = (path: string) => readPlugin(mastodon, base + path);

test("every status path shape reads the instance API", async () => {
  expect(mastodon.match).toBeUndefined();
  expect(mastodon.probe).toBeDefined();
  for (const path of ["/@ada/110", "/@ada@example.social/110", "/users/ada/statuses/110/"]) {
    const item = (await claim(path))!;
    expect(item.externalId).toBe(status.uri);
    expect(item.url).toBe(status.url);
    expect(item.author).toBe("Ada (@ada@example.social)");
    expect(item.text).toBe("Spoilers\n\n@bob Tea & cake\n\nSee blog.example.org/a/lo…\nBye\n\nTea\n\nCoffee\n\nBob (@bob@other.example): Quoted words");
    expect(item.attachments).toMatchObject([{ type: "image", url: "https://files.example.social/1.png", width: 800, height: 600, alt: "A teapot" }]);
    expect(item.meta).toMatchObject({ replyingTo: "bob@other.example", warning: "Spoilers", counts: { replies: 2, boosts: 5, favourites: 1200 },
      poll: { voters: 4, closed: true }, runs: [{ text: "@bob", href: "https://other.example/@bob" }, " Tea & cake\n\nSee ",
        { text: "blog.example.org/a/lo…", href: "https://blog.example.org/a/long/path" }, "\nBye"], quoted: { author: { user: "bob", instance: "other.example" } } });
  }
});

test("other links pass without a request, and an unconfirmed claim passes too", async () => {
  requested.length = 0;
  for (const path of ["/@ada", "/@ada/about", "/watch?v=110", "/users/ada"]) expect(await claim(path)).toBeUndefined();
  expect(requested).toEqual([]);
  expect(await claim("/@ada/404")).toBeUndefined();
  expect(await claim("/@ada/111")).toBeUndefined();
  expect(requested).toEqual(["/api/v1/statuses/404", "/api/v1/statuses/111"]);
});

test("render escapes hostile text and folds the warning", async () => {
  const item = (await claim("/@ada/110"))!;
  const evil = '<img src=x onerror="alert(1)">';
  const meta: Meta = { ...item.meta!, warning: evil, author: { ...item.meta!.author, name: evil }, runs: [evil, { text: evil, href: "https://a.example" }] };
  const b: Bookmark<Meta> = { ...item, meta, id: "a:1", accountId: "a", plugin: "mastodon", savedAt: "", attachments: item.attachments!, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    const v = renderView(mastodon, b, view);
    expect(v.blocks.some((blk) => blk.kind === "disclosure" && blk.summary === evil)).toBe(true);
    const out = renderHtml(mastodon, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(out).toContain('<details class="bmk-disclosure"><summary>&lt;img');
  }
});
