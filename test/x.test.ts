import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Page, Response } from "playwright-core";
import x from "../plugins/x";
import { NeedsAuth } from "../src/contracts";

const url = new URL("https://x.com/example/status/1");
const account = { id: "x", plugin: "x", profile: "test", status: "idle", enabled: true } as const;

function fetchPost(response?: Partial<Response>, finalUrl = url.href, loggedOut = false) {
  const events = new EventEmitter();
  const page = {
    url: () => finalUrl,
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
  return x.fetch({ page, account, log() {}, settings: {} }, url);
}

test("reads TweetDetail delivered during navigation and indexes the conversation as plain text", async () => {
  function tweet(id: number, parent: number, user = "example") {
    return {
      rest_id: String(id), core: { user_results: { result: { core: { name: user, screen_name: user } } } },
      legacy: { user_id_str: user, in_reply_to_status_id_str: String(parent), created_at: "2026-01-01",
        full_text: `Part ${id} &lt;x&gt; &amp; &amp;lt; &#65;` },
    };
  }
  const node = (result: ReturnType<typeof tweet>) => ({ itemType: "TimelineTweet", tweet_results: { result } });
  const ancestor = tweet(20, 19, "other");
  const focal = { ...tweet(1, 20), quoted_status_result: { result: tweet(30, 29, "quoted") } };
  const replies = Array.from({ length: 6 }, (_, i) => ({ item: { itemContent: node(tweet(i + 2, i + 1)) } }));
  const entries = [
    { entryId: "tweet-20", content: { itemContent: node(ancestor) } },
    { entryId: "tweet-1", content: { itemContent: node(focal) } },
    { entryId: "conversationthread-2", content: { items: replies } },
  ];
  const saved = await fetchPost({
    url: () => 'https://x.com/i/api/graphql/test/TweetDetail?variables={"focalTweetId":"1"}',
    status: () => 200,
    json: async () => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ entries }] } } }),
  });
  expect(saved?.meta?.thread).toMatchObject([2, 3, 4, 5, 6, 7].map(id => ({ id: String(id) })));
  expect(saved?.meta?.threadIndex).toBe(0);
  expect(saved?.partial).toBeUndefined();
  for (const id of [1, 7, 20, 30]) expect(saved?.text).toContain(`Part ${id} <x> & &lt; &#65;`);
});

test("classifies both a login redirect and X's logged-out post page as NeedsAuth", async () => {
  await expect(fetchPost(undefined, "https://x.com/i/flow/login")).rejects.toBeInstanceOf(NeedsAuth);
  await expect(fetchPost(undefined, url.href, true)).rejects.toBeInstanceOf(NeedsAuth);
});

test("names the observed operation when the signed-in page omits TweetDetail", async () => {
  await expect(fetchPost({ url: () => "https://x.com/i/api/graphql/test/Viewer" })).rejects.toThrow("GraphQL operations seen: Viewer");
});
