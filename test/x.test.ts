import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Page, Response } from "playwright-core";
import x from "../plugins/x";
import { NeedsAuth } from "../src/contracts";
import { renderHtml, renderView } from "./plugin-helper";

const url = new URL("https://x.com/example/status/1");
const account = { id: "x", plugin: "x", profile: "test", status: "idle", enabled: true } as const;

function fetchPost(response?: Partial<Response>, { finalUrl = url.href, loggedOut = false, replies, get }: {
  finalUrl?: string; loggedOut?: boolean; replies?: boolean; get?: (url: string) => unknown;
} = {}) {
  const events = new EventEmitter();
  const page = {
    url: () => finalUrl,
    request: { get },
    waitForTimeout: async () => {},
    getByTestId: () => ({ isVisible: async () => false }),
    locator: (selector: string) => ({ count: async () => Number(loggedOut && selector.includes("entry-client-logged-out")) }),
    goto: async () => { if (response) events.emit("response", response); },
    waitForResponse: (matches: (r: Response) => boolean) => new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No matching response")), 100);
      events.on("response", (r: Response) => {
        if (matches(r)) { clearTimeout(timer); resolve(r); }
      });
    }),
  } as unknown as Page;
  return x.fetch!({ page, account, settings: {}, log() {} }, url, replies === undefined ? undefined : { replies });
}

function tweet(id: number, parent: number, user = "example") {
  return {
    rest_id: String(id), core: { user_results: { result: { core: { name: user, screen_name: user } } } },
    legacy: { user_id_str: user, in_reply_to_status_id_str: String(parent), created_at: "2026-01-01",
      full_text: `Part ${id} &lt;x&gt; &amp; &amp;lt; &#65;` },
  };
}
const node = (result: unknown) => ({ itemType: "TimelineTweet", tweet_results: { result } });
function detail(entries: unknown[]) {
  return {
    url: () => 'https://x.com/i/api/graphql/test/TweetDetail?variables={"focalTweetId":"1"}',
    status: () => 200,
    json: async () => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ entries }] } } }),
    request: () => ({ headers: () => ({}) }) as ReturnType<Response["request"]>,
    dispose: async () => {},
  };
}

test("reads TweetDetail delivered during navigation and indexes the conversation as plain text", async () => {
  const ancestor = tweet(20, 19, "other");
  const focal = { ...tweet(1, 20), quoted_status_result: { result: tweet(30, 29, "quoted") } };
  const replies = Array.from({ length: 6 }, (_, i) => ({ item: { itemContent: node(tweet(i + 2, i + 1)) } }));
  const entries = [
    { entryId: "tweet-20", content: { itemContent: node(ancestor) } },
    { entryId: "tweet-1", content: { itemContent: node(focal) } },
    { entryId: "conversationthread-2", content: { items: replies } },
  ];
  const saved = await fetchPost(detail(entries));
  expect(saved?.meta?.thread).toMatchObject([2, 3, 4, 5, 6, 7].map(id => ({ id: String(id) })));
  expect(saved?.meta?.threadIndex).toBe(0);
  expect(saved?.partial).toBeUndefined();
  for (const id of [1, 7, 20, 30]) expect(saved?.text).toContain(`Part ${id} <x> & &lt; &#65;`);
});

const focalEntry = { entryId: "tweet-1", content: { itemContent: node(tweet(1, 0)) } };
const bottom = { entryId: "cursor-bottom", content: { cursorType: "Bottom", value: "next-ranked" } };
const moduleItem = (itemContent: unknown) => ({ item: { itemContent } });
function branch(id: number, ...items: unknown[]) {
  return { entryId: "conversationthread-" + id, content: { items: items.map(moduleItem) } };
}

test("keeps ranked replies and their descendants outside the searchable self-thread", async () => {
  function photo(id: number, parent: number, user: string) {
    const t = tweet(id, parent, user);
    return node({ ...t, legacy: { ...t.legacy,
      extended_entities: { media: [{ type: "photo", media_url_https: `https://example.org/${id}.jpg` }] },
    } });
  }
  const ranked = Array.from({ length: 22 }, (_, i) => 90 - i);
  const first = detail([
    focalEntry, branch(2, photo(2, 1, "example")),
    branch(3, { ...node(tweet(3, 1, "advertiser")), promotedMetadata: {} }),
    { ...branch(4, node(tweet(4, 1, "suggested"))), entryId: "who-to-follow-4" },
    branch(5, node({ __typename: "TweetTombstone" })),
    branch(90, photo(90, 1, "reader"), photo(101, 90, "example"), node(tweet(102, 101)), node(tweet(103, 90))),
    ...ranked.slice(1).map(id => branch(id, node(tweet(id, 1, "reader")))), bottom,
  ]);
  const saved = await fetchPost(first);
  expect(saved?.meta?.thread).toMatchObject([{ id: "2" }]);
  expect(saved?.meta?.replies).toMatchObject(ranked.map(id => ({ id: String(id) })));
  const [firstReply] = saved?.meta?.replies as { media: unknown[]; replies: unknown[] }[];
  expect(firstReply).toMatchObject({ media: [{ attachment: 1 }], replies: [{ id: "101", media: [{ attachment: 2 }], replies: [{ id: "102" }] }, { id: "103" }] });
  expect(saved?.attachments?.map(a => a.url)).toEqual([2, 90, 101].map(id => `https://example.org/${id}.jpg?name=orig`));
  expect(saved?.text).not.toContain("Part 90");
  expect(saved?.text).not.toContain("Part 101");
  const bookmark = {
    ...saved!, id: "x:1", accountId: "x", plugin: "x", savedAt: "2026-01-01", attachments: saved!.attachments!,
    collections: [], tags: [], text: saved!.text!, meta: saved!.meta!,
  };
  const opened = renderHtml(x, bookmark, "detail");
  expect(opened).toContain("Part 69");
  expect(opened).toContain("Part 102");
  expect(opened).toContain("Part 103");
  expect(opened).toContain("Show more replies");
});

test("loads one additional page when asked even if ten replies are already visible", async () => {
  const count = 10;
  const branches = Array.from({ length: count }, (_, i) => branch(i + 2, node(tweet(i + 2, 1, "reader"))));
  const cursors: string[] = [];
  const saved = await fetchPost(detail([focalEntry, ...branches, bottom]), {
    replies: true, get(href) {
      if (cursors.length) throw new Error("Requested a third reply page");
      cursors.push(JSON.parse(new URL(href).searchParams.get("variables")!).cursor);
      return detail([branches[0], branch(50, node(tweet(50, 1, "reader"))), bottom]);
    },
  });
  expect(cursors).toEqual(["next-ranked"]);
  expect(saved?.meta?.replies).toHaveLength(count + 1);
  expect((saved?.meta?.replies as unknown[]).at(-1)).toMatchObject({ id: "50" });
});

test("classifies both a login redirect and X's logged-out post page as NeedsAuth", async () => {
  await expect(fetchPost(undefined, { finalUrl: "https://x.com/i/flow/login" })).rejects.toBeInstanceOf(NeedsAuth);
  await expect(fetchPost(undefined, { loggedOut: true })).rejects.toBeInstanceOf(NeedsAuth);
});

test("names the observed operation when the signed-in page omits TweetDetail", async () => {
  await expect(fetchPost({ url: () => "https://x.com/i/api/graphql/test/Viewer" })).rejects.toThrow("GraphQL operations seen: Viewer");
});

test("the opened post offers to load its conversation, then shows replies with their text escaped", () => {
  const who = (handle: string) => ({ name: handle, handle, verified: false });
  const said = (id: string, text: string, more = {}) => ({ id, url: `https://x.com/r/status/${id}`, createdAt: "2026-01-01", author: who("reader"), text, counts: {}, media: [], entities: [], ...more });
  const b = {
    id: "x:1", accountId: "x", plugin: "x", externalId: "1", url: url.href, savedAt: "2026-01-01", attachments: [], collections: [], tags: [], text: "",
    meta: { author: who("example"), text: "hello", entities: [], media: [], counts: { replies: 2 }, replyingTo: "other", inThread: true },
  };
  const unloaded = renderHtml(x, b, "detail");
  for (const action of ['data-action="refresh">', 'data-action="replies">']) expect(unloaded).toContain(action);
  expect(unloaded).toContain("Show conversation");
  expect(renderHtml(x, b, "card")).not.toContain("data-action");

  const hostile = '<img src=x onerror="alert(1)">';
  const replies = [said("2", hostile, { replies: [said("3", "</article><script>alert(2)</script>")] })];
  const loadedBookmark = { ...b, meta: { ...b.meta, replies } };
  const loadedView = renderView(x, loadedBookmark, "detail");
  const commentsBlock = loadedView.blocks.find((blk) => blk.kind === "comments");
  expect(commentsBlock?.kind === "comments" && commentsBlock.items[0]?.replies?.length).toBe(1);
  const loaded = renderHtml(x, loadedBookmark, "detail");
  expect(loaded).not.toContain('data-action="replies"');
  expect(loaded).not.toContain("<script>");
  expect(loaded).not.toContain("<img src=x");
  expect(loaded).toContain("&lt;img src=x onerror=");
  expect(loaded).toContain('class="thread-branch"');
});
