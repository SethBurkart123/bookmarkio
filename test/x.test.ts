import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Page, Response } from "playwright-core";
import x, { type Meta } from "../plugins/x";
import { NeedsAuth, type Item } from "../src/contracts";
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

function tsrHtml(...payloads: unknown[]) {
  const chunks = payloads.map((p, i) => {
    const encoded = JSON.stringify(JSON.stringify(p));
    return `<script>($R=>$R[1].next($R[${i}]={kind:1,result:{kind:"Result.Ok",value:${encoded}}}))</script>`;
  });
  return `<!doctype html><html><body>${chunks.join("")}</body></html>`;
}

function relayTweet(id: string, user: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: {
      user_results: {
        result: {
          rest_id: `u-${user}`,
          core: { name: user, screen_name: user },
          avatar: { image_url: `https://pbs.twimg.com/${user}_normal.jpg` },
          verification: { is_blue_verified: true },
        },
      },
    },
    details: { created_at_ms: Date.parse("2026-12-09T01:00:00.000Z"), full_text: text, hashtag_entities: [], cashtag_entities: [] },
    counts: { reply_count: 2, retweet_count: 3, favorite_count: 10, bookmark_count: 5 },
    legacy: { conversation_id_str: id, entities: {}, lang: "en" },
    media_entities2: [],
    mention_entities: [],
    url_entities: [],
    views: { count: "420" },
    ...extra,
  };
}

test("whoami reads both Classic __INITIAL_STATE__ and Relay TSR viewer payloads", async () => {
  const classicHtml = `<script>window.__INITIAL_STATE__=${JSON.stringify({
    session: { user_id: "1" },
    entities: { users: { entities: { "1": { name: "Classic User", screen_name: "classic", profile_image_url_https: "https://example.org/c.jpg" } } } },
  })};window.__META_DATA__={};</script>`;
  const classicPage = {
    url: () => "https://x.com/home",
    goto: async () => ({ status: () => 200, text: async () => classicHtml }),
  } as unknown as Page;
  expect(await x.whoami!({ page: classicPage, account, settings: {}, log() {} })).toEqual({
    name: "Classic User", handle: "@classic", avatar: "https://example.org/c.jpg",
  });

  const relayHtml = tsrHtml({
    data: {
      viewer: {
        user_results: {
          result: {
            core: { name: "Relay User", screen_name: "relay" },
            avatar: { image_url: "https://example.org/r.jpg" },
          },
        },
      },
    },
  });
  const relayPage = {
    url: () => "https://x.com/home",
    goto: async () => ({ status: () => 200, text: async () => relayHtml }),
  } as unknown as Page;
  expect(await x.whoami!({ page: relayPage, account, settings: {}, log() {} })).toEqual({
    name: "Relay User", handle: "@relay", avatar: "https://example.org/r.jpg",
  });
});

test("sync reads Relay SSR page 1 and paginates page 2 via api.x.com GraphQL across Bookmarks, Likes and Reposts", async () => {
  const relayEntry = (t: unknown) => ({
    entry_id: `tweet-${(t as { rest_id: string }).rest_id}`,
    content: { __typename: "TimelineTimelineItem", content: { __typename: "TimelineTweet", tweet_results: { result: t } } },
  });
  const relayCursor = (value: string) => ({
    entry_id: "cursor-bottom-1",
    content: { __typename: "TimelineTimelineCursor", cursor_type: "Bottom", value },
  });

  const bmPage1 = tsrHtml({
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [{
            __typename: "TimelineAddEntries",
            entries: [
              relayEntry(relayTweet("100", "alice", "First relay bookmark", {
                legacy: { conversation_id_str: "100", entities: { media: [{ expanded_url: "https://x.com/alice/status/100/photo/1" }] }, lang: "en" },
                media_entities2: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/abc.jpg", original_info: { width: 800, height: 600 } }],
                quoted_tweet_results: { result: relayTweet("99", "bob", "Quoted relay post") },
              })),
              relayCursor("cursor-2"),
            ],
          }],
        },
      },
    },
  });
  const bmPage2 = {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [{
            __typename: "TimelineAddEntries",
            entries: [relayEntry(relayTweet("101", "carol", "Second page bookmark"))],
          }],
        },
      },
    },
  };

  const events = new EventEmitter();
  let scrolled = 0;
  const page = {
    url: () => "https://x.com/i/history",
    on: (ev: string, fn: (...a: any[]) => void) => events.on(ev, fn),
    off: (ev: string, fn: (...a: any[]) => void) => events.off(ev, fn),
    waitForTimeout: async () => {},
    evaluate: async () => {
      if (++scrolled === 1) {
        events.emit("response", {
          url: () => "https://api.x.com/graphql/abc123/BookmarkTimeline?variables=%7B%7D",
          status: () => 200,
          ok: () => true,
          headers: () => ({}),
          json: async () => bmPage2,
        });
      }
    },
    goto: async () => ({ status: () => 200, ok: () => true, text: async () => bmPage1 }),
  } as unknown as Page;

  const items: Item<Meta>[] = [];
  for await (const it of x.sync!({ page, account, settings: {}, log() {} }, { id: "bookmarks", name: "Bookmarks" })) {
    if (!("handoff" in it)) items.push(it);
  }
  expect(items.map((i) => i.externalId)).toEqual(["100", "101"]);
  expect(items[0]?.meta?.counts).toEqual({ replies: 2, reposts: 3, likes: 10, bookmarks: 5, views: 420 });
  expect(items[0]?.meta?.author.verified).toBe(true);
  expect(items[0]?.meta?.quoted?.id).toBe("99");
  expect(items[0]?.attachments?.[0]?.url).toBe("https://pbs.twimg.com/media/abc.jpg?name=orig");

  // Reposts using Relay's profile_user_reposts_timeline + plural retweeted_status_results
  const repHtml = tsrHtml({
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_reposts_timeline: {
            timeline: {
              instructions: [{
                __typename: "TimelineAddEntries",
                entries: [
                  relayEntry(relayTweet("200", "me", "RT @orig: hi", {
                    legacy: {
                      conversation_id_str: "200",
                      entities: {},
                      lang: "en",
                      retweeted_status_results: { result: relayTweet("201", "orig", "Original reposted text") },
                    },
                  })),
                ],
              }],
            },
          },
        },
      },
    },
  });
  const repPage = {
    url: () => "https://x.com/me/reposts",
    on: () => {},
    off: () => {},
    waitForTimeout: async () => {},
    goto: async () => ({ status: () => 200, ok: () => true, text: async () => repHtml }),
  } as unknown as Page;
  const reposted: Item<Meta>[] = [];
  for await (const it of x.sync!(
    { page: repPage, account: { ...account, identity: { name: "Me", handle: "@me" } }, settings: {}, log() {} },
    { id: "reposts", name: "Reposts" },
  )) {
    if (!("handoff" in it)) reposted.push(it);
  }
  expect(reposted.map((i) => i.externalId)).toEqual(["201"]);
  expect(reposted[0]?.meta?.repostedBy?.handle).toBe("me");
});

test("fetch reads Relay SSR TweetDetail conversation with parents, replies and cursor", async () => {
  const parent = relayTweet("50", "upstage", "Parent announcement");
  const focal = relayTweet("51", "max", "@upstage nice", {
    reply_to_results: { rest_id: "50" },
    reply_to_user_results: { rest_id: "u-upstage", result: { core: { screen_name: "upstage" } } },
  });
  const reply = relayTweet("52", "reader", "@max agreed", {
    reply_to_results: { rest_id: "51" },
    reply_to_user_results: { rest_id: "u-max", result: { core: { screen_name: "max" } } },
  });
  const detailHtml = tsrHtml(
    // First payload only has single tweet; plugin must prefer the full conversation payload below.
    { data: { tweet_result_by_rest_id: { result: focal } } },
    {
      data: {
        tweet_result_by_rest_id: { result: focal },
        threaded_conversation_with_injections_v2: {
          instructions: [{
            __typename: "TimelineAddEntries",
            entries: [
              { entry_id: "tweet-50", content: { __typename: "TimelineTimelineItem", content: { __typename: "TimelineTweet", tweet_results: { result: parent } } } },
              { entry_id: "tweet-51", content: { __typename: "TimelineTimelineItem", content: { __typename: "TimelineTweet", tweet_results: { result: focal } } } },
              {
                entry_id: "conversationthread-52",
                content: {
                  __typename: "TimelineTimelineModule",
                  items: [{ entry_id: "conversationthread-52-tweet-52", item: { content: { __typename: "TimelineTweet", tweet_results: { result: reply } } } }],
                },
              },
              { entry_id: "cursor-bottom-1", content: { __typename: "TimelineTimelineCursor", cursor_type: "Bottom", value: "more-replies" } },
            ],
          }],
        },
      },
    },
  );
  const page = {
    url: () => "https://x.com/max/status/51",
    waitForTimeout: async () => {},
    getByTestId: () => ({ isVisible: async () => false }),
    locator: () => ({ count: async () => 0 }),
    goto: async () => ({ status: () => 200, ok: () => true, text: async () => detailHtml }),
    waitForResponse: () => new Promise(() => {}),
  } as unknown as Page;

  const saved = await x.fetch!({ page, account, settings: {}, log() {} }, new URL("https://x.com/max/status/51"));
  expect(saved?.externalId).toBe("51");
  expect(saved?.meta?.parents?.map((p) => p.id)).toEqual(["50"]);
  expect(saved?.meta?.replies?.map((r) => r.id)).toEqual(["52"]);
  expect(saved?.meta?.moreReplies).toBe(true);
});

test("thread detail renders a header for every post and strips trailing unlinked t.co quote/media links", () => {
  const who = { name: "Ada Lovelace", handle: "adalovelace", verified: true, avatar: "https://pbs.twimg.com/a_normal.jpg" };
  const quoted = {
    id: "q1", url: "https://x.com/vivien/status/q1", createdAt: "2026-11-26T00:00:00.000Z",
    author: { name: "Vivien", handle: "vivien", verified: true }, text: "Plato's Key", counts: {}, media: [], entities: [],
  };
  const b = {
    id: "x:1", accountId: "x", plugin: "x", externalId: "1", url: "https://x.com/adalovelace/status/1",
    savedAt: "2026-12-09T00:00:00.000Z", createdAt: "2026-12-09T00:00:00.000Z",
    attachments: [{ type: "image" as const, url: "https://pbs.twimg.com/media/1.jpg" }],
    collections: ["Bookmarks"], tags: [], text: "",
    meta: {
      author: who,
      text: "First post https://t.co/tvpwDqinId",
      entities: [],
      media: [{ attachment: 0, type: "photo" as const }],
      counts: { likes: 10 },
      threadIndex: 0,
      thread: [
        {
          id: "2", url: "https://x.com/adalovelace/status/2", createdAt: "2026-12-09T00:01:00.000Z",
          author: who, text: "Second post https://t.co/k11ZvCoy4I", entities: [], media: [], counts: {}, quoted,
        },
      ],
    },
  };
  const view = renderView(x, b, "detail");
  const thread = view.blocks.find((blk) => blk.kind === "thread");
  expect(thread?.kind).toBe("thread");
  if (thread?.kind === "thread") {
    expect(thread.posts).toHaveLength(2);
    expect(thread.posts[0]?.blocks[0]?.kind).toBe("header");
    expect(thread.posts[1]?.blocks[0]?.kind).toBe("header");
  }
  const html = renderHtml(x, b, "detail");
  expect(html).not.toContain("https://t.co/tvpwDqinId");
  expect(html).not.toContain("https://t.co/k11ZvCoy4I");
});
