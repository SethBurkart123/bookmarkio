import type { Page, Response } from "playwright-core";
import {
  articleContent,
  blocks,
  html,
  renderArticle,
  definePlugin,
  formatCount,
  formatDateTime,
  formatDuration,
  formatFull,
  mediaSrc,
  NeedsAuth,
  type ActionItem,
  type Attachment,
  type Author as ViewAuthor,
  type Block,
  type Bookmark,
  type CommentNode,
  type Item,
  type MediaItem,
  type MetricItem,
  type PollOption,
  type TextRun,
  type View,
} from "bookmarkio";
import { defineCapture } from "bookmarkio/capture";

// X varies optional fields by tweet type and by web client version.
type Raw = Record<string, any>;
type Author = { name: string; handle: string; avatar?: string; verified: boolean };
type Entity = { start: number; end: number; kind: "link" | "mention" | "hashtag" | "symbol"; url: string };
type Media = {
  attachment: number; // Index in Item.attachments, also for quoted media.
  type: "photo" | "video" | "animated_gif";
  poster?: string; width?: number; height?: number; aspect?: [number, number]; durationMs?: number; alt?: string;
};
type Poll = { options: PollOption[]; footer?: string };
type Post = {
  replies?: Post[]; // Loaded answers to this reply.
  quoted?: Post; // One level of quoting, with media indexed into the same attachments.
  id: string; url: string; author: Author; text: string; createdAt: string;
  counts: { replies?: number; reposts?: number; likes?: number; bookmarks?: number; views?: number };
  media: Media[]; entities: Entity[]; language?: string; replyingTo?: string;
  card?: { title?: string; description?: string; image?: string; url?: string };
  article?: { title: string; preview?: string; cover?: number; body?: string };
  poll?: Poll;
};
export type Meta = Omit<Post, "id" | "url" | "createdAt" | "replies"> & {
  // text is the main post alone. Entity offsets are UTF-16 indices into each post's own text.
  capturePreview?: true;
  parents?: Post[]; // Visible ancestors in a mixed-author conversation, root to direct parent.
  replies?: Post[]; // Replies returned in the loaded conversation pages.
  moreReplies?: boolean; // The initial response offered another page of replies.
  thread?: Post[]; // Other posts in the author's self-reply chain, in reading order.
  threadIndex?: number; // Zero-based position of the focal post in the full chain.
  inThread?: boolean; // X marked a self-thread or identified this post as a self-reply.
  repostedBy?: Author; // The wrapper's author, the signed-in owner for Reposts, shown in the repost byline.
};

function author(tweet: Raw): Author {
  const user = tweet.core?.user_results?.result;
  const handle = user?.core?.screen_name ?? user?.legacy?.screen_name;
  const name = user?.core?.name ?? user?.legacy?.name;
  if (!handle || !name) throw new Error("X tweet is missing its author");
  return {
    name,
    handle,
    avatar: user.avatar?.image_url ?? user.legacy?.profile_image_url_https,
    verified: !!(user.is_blue_verified || user.verification?.is_blue_verified || user.verification?.verified || user.legacy?.verified),
  };
}

const articleOf = (tweet?: Raw) => tweet?.article?.article_results?.result;

function richText(tweet: Raw) {
  const article = articleOf(tweet);
  if (article?.title) {
    const text = [article.title.trim(), article.plain_text || article.preview_text].filter(Boolean).join("\n\n");
    return { text, entities: [] };
  }
  const note = tweet.note_tweet?.note_tweet_results?.result;
  const source = note?.text ?? tweet.legacy?.full_text ?? tweet.details?.full_text;
  if (typeof source !== "string") throw new Error("X tweet is missing its text");
  const set = note?.entity_set ?? tweet.legacy?.entities ?? {};
  // Relay tweets include stub legacy.entities.media entries ({ expanded_url } only) alongside full media_entities2.
  const mediaEnts = note ? (set.media ?? []) : (tweet.media_entities2?.length ? tweet.media_entities2 : (set.media ?? []));
  const urlEnts = note ? (set.urls ?? []) : (tweet.url_entities?.length ? tweet.url_entities : (set.urls ?? []));
  const mentionEnts = note ? (set.user_mentions ?? []) : (tweet.mention_entities?.length ? tweet.mention_entities : (set.user_mentions ?? []));
  const hashtagEnts = note ? (set.hashtags ?? []) : (tweet.details?.hashtag_entities?.length ? tweet.details.hashtag_entities : (set.hashtags ?? []));
  const symbolEnts = note ? (set.symbols ?? []) : (tweet.details?.cashtag_entities?.length ? tweet.details.cashtag_entities : (set.symbols ?? []));
  const chars = Array.from(source);
  const spans: (Entity & { label: string })[] = [];
  function add(raw: Raw, kind: Entity["kind"], url: string, label: string) {
    if (raw.indices && url) spans.push({ start: raw.indices[0], end: raw.indices[1], kind, url, label });
  }
  for (const e of [...mediaEnts, ...urlEnts]) add(e, "link", e.expanded_url ?? e.url, e.expanded_url ?? e.url);
  for (const e of mentionEnts) add(e, "mention", "https://x.com/" + e.screen_name, chars.slice(...e.indices).join(""));
  for (const e of hashtagEnts) add(e, "hashtag", "https://x.com/hashtag/" + encodeURIComponent(e.text), chars.slice(...e.indices).join(""));
  for (const e of symbolEnts) add(e, "symbol", "https://x.com/search?q=%24" + encodeURIComponent(e.text), chars.slice(...e.indices).join(""));
  let cursor = 0, text = "";
  const entities: Entity[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start < cursor) continue;
    text += chars.slice(cursor, span.start).join("");
    const start = text.length;
    text += span.label;
    entities.push({ start, end: text.length, kind: span.kind, url: span.url });
    cursor = span.end;
  }
  return { text: text + chars.slice(cursor).join(""), entities };
}

function pollData(tweet: Raw): Poll | undefined {
  const card = tweet.card?.legacy;
  if (!card?.name?.startsWith("poll")) return;
  const fields = Object.fromEntries((card.binding_values ?? []).map((b: Raw) => [b.key, b.value]));
  const raw: { label: string; votes?: number }[] = [];
  for (let i = 1; i <= 4; i++) {
    const label = fields[`choice${i}_label`]?.string_value;
    if (!label) break;
    const count = fields[`choice${i}_count`]?.string_value;
    raw.push({ label, votes: count != null && /^\d+$/.test(count) ? Number(count) : undefined });
  }
  if (!raw.length) return;
  const total = raw.reduce((sum, o) => sum + (o.votes ?? 0), 0);
  const max = Math.max(...raw.map((o) => o.votes ?? 0));
  const final = fields.counts_are_final?.boolean_value;
  return {
    options: raw.map((o) => ({
      label: o.label,
      votes: o.votes,
      percent: total > 0 && o.votes != null ? Math.round((o.votes / total) * 100) : undefined,
      winner: final && max > 0 && o.votes === max ? true : undefined,
    })),
    footer: [total > 0 ? `${formatFull(total)} votes` : undefined, final ? "Final results" : undefined].filter(Boolean).join(" · ") || undefined,
  };
}

function linkCard(tweet: Raw): Post["card"] {
  const card = tweet.card?.legacy;
  if (!card || card.name?.startsWith("poll")) return;
  const fields = Object.fromEntries((card.binding_values ?? []).map((b: Raw) => [b.key, b.value]));
  const target = fields.card_url?.string_value ?? card.url;
  const urls = [
    ...(tweet.note_tweet?.note_tweet_results?.result?.entity_set?.urls ?? []),
    ...(tweet.legacy?.entities?.urls ?? []),
    ...(tweet.url_entities ?? []),
  ];
  const url = urls.find(e => e.url === target)?.expanded_url ?? target;
  if (fields.unified_card?.string_value) {
    const unified = JSON.parse(fields.unified_card.string_value);
    const parts = Object.values<Raw>(unified.component_objects ?? {});
    const details = parts.find(p => p.type === "details")?.data;
    const media = parts.find(p => p.type === "media")?.data;
    return {
      title: details?.title?.content,
      description: details?.subtitle?.content,
      image: unified.media_entities?.[media?.id]?.media_url_https,
      url: unified.destination_objects?.[details?.destination ?? media?.destination]?.data?.url_data?.url ?? url,
    };
  }
  return {
    title: fields.title?.string_value,
    description: fields.description?.string_value,
    url,
    image: (
      fields.photo_image_full_size_original
      ?? fields.photo_image_full_size_large
      ?? fields.thumbnail_image_original
      ?? fields.thumbnail_image
    )?.image_value?.url,
  };
}

// X renders rich blocks between several runs of prose. Keep their order, not the editor's controls or styles.
async function readArticle(page: Page, url: string) {
  const body = page.locator('[data-article-part="body"]').first();
  const source = await body.evaluate(root => {
    const copy = root.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll("script, style, button, svg, .katex:has(math) .katex-html, annotation")) el.remove();
    for (const frame of copy.querySelectorAll('[data-slot="embedded-tweet-frame"]')) {
      const link = frame.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
      if (!link) continue;
      const name = frame.querySelector("[dir]")?.textContent;
      const handle = frame.querySelector('a[href] span[dir]')?.textContent;
      const text = frame.querySelector("[lang]");
      const post = document.createElement("aside");
      link.textContent = name ? [name, handle?.startsWith("@") && handle].filter(Boolean).join(" ") : "View post on X";
      post.append(link);
      if (text) post.append(text);
      for (const media of frame.querySelectorAll('img[src*="/media/"], video')) post.append(media);
      frame.replaceWith(post);
    }
    for (const code of copy.querySelectorAll(".x-article-code")) {
      const pre = code.querySelector("pre");
      if (pre) code.replaceWith(pre);
    }
    for (const el of copy.querySelectorAll("[data-article-body-html], .x-article-body")) el.replaceWith(...el.childNodes);
    for (const link of copy.querySelectorAll("a:has(img)")) {
      if (link.textContent?.trim() && !link.closest("aside")) {
        const preview = document.createElement("aside");
        link.replaceWith(preview);
        preview.append(link);
      }
    }
    return copy.innerHTML;
  }, undefined, { timeout: 3000 });
  return articleContent(source, url, { html: true });
}

function post(tweet: Raw, attachments: Attachment[]): Post {
  const user = author(tweet);
  const l = tweet.legacy ?? {};
  const d = tweet.details ?? {};
  const c = tweet.counts ?? {};
  if (!tweet.rest_id) throw new Error("X tweet is missing its ID");
  const url = `https://x.com/${user.handle}/status/${tweet.rest_id}`;
  const media: Media[] = [];
  const rawMedia = tweet.media_entities2?.length
    ? tweet.media_entities2
    : (l.extended_entities?.media ?? l.entities?.media ?? []);
  for (const m of rawMedia) {
    const photo = m.type === "photo";
    const info = m.video_info;
    const mp4 = info?.variants?.filter((v: Raw) => v.content_type === "video/mp4")
      .sort((a: Raw, b: Raw) => (b.bitrate ?? 0) - (a.bitrate ?? 0)) ?? [];
    const variants: Record<number, string> = {};
    for (const v of mp4) {
      const height = v.url?.match(/\/\d+x(\d+)\//)?.[1];
      if (height) variants[Number(height)] ??= v.url;
    }
    const src = URL.parse((photo ? m.media_url_https : mp4[0]?.url ?? url) ?? "");
    if (!src || !/^https?:$/.test(src.protocol)) continue;
    if (photo) src.searchParams.set("name", "orig");
    const width = m.original_info?.width;
    const height = m.original_info?.height;
    const alt = m.ext_alt_text || undefined;
    const poster = photo ? undefined : m.media_url_https;
    const durationMs = info?.duration_millis;
    media.push({
      attachment: attachments.length,
      type: m.type,
      poster,
      width,
      height,
      aspect: info?.aspect_ratio,
      durationMs,
      alt,
    });
    attachments.push({
      type: photo ? "image" : "video",
      url: src.href,
      ...(Object.keys(variants).length > 1 && { variants }),
      width,
      height,
      alt,
      poster,
      duration: durationMs != null ? durationMs / 1000 : undefined,
    });
  }
  const article = articleOf(tweet);
  const image = article?.cover_media_results?.result?.media_info ?? article?.cover_media?.media_info;
  const coverUrl = web(image?.original_img_url);
  const cover = coverUrl ? attachments.length : undefined;
  if (coverUrl) attachments.push({ type: "image", url: coverUrl, width: image.original_img_width, height: image.original_img_height });
  const rawCreated = l.created_at ?? d.created_at_ms;
  const replyingTo =
    l.in_reply_to_screen_name
    ?? tweet.reply_to_user_results?.result?.core?.screen_name
    ?? tweet.reply_to_user_results?.result?.legacy?.screen_name
    ?? undefined;
  return {
    id: tweet.rest_id,
    url,
    author: user,
    createdAt: rawCreated != null ? new Date(rawCreated).toISOString() : "",
    ...richText(tweet),
    article: article?.title ? {
      title: article.title.trim(),
      preview: article.preview_text,
      cover,
    } : undefined,
    media,
    language: l.lang,
    replyingTo,
    card: linkCard(tweet),
    poll: pollData(tweet),
    counts: {
      replies: l.reply_count ?? c.reply_count,
      reposts: l.retweet_count ?? c.retweet_count,
      likes: l.favorite_count ?? c.favorite_count,
      bookmarks: l.bookmark_count ?? c.bookmark_count,
      views: tweet.views?.count != null ? Number(tweet.views.count) : undefined,
    },
  };
}

function unwrap(result?: Raw): Raw | undefined {
  if (result?.__typename === "TweetWithVisibilityResults") result = result.tweet;
  if (!result || ["TweetTombstone", "TweetUnavailable"].includes(result.__typename)) return;
  if (!result.legacy && !result.details) throw new Error("Unexpected X tweet result: " + result.__typename);
  return result;
}

// X's API text escapes these three, and its entity offsets count the escaped form.
const unescape = (s: string) => s.replace(/&(amp|lt|gt);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">" })[c]!);
const byline = (a: Author) => `${a.name} (@${a.handle})`;
const attributed = (p: Post) => `\n\n${byline(p.author)}: ${unescape(p.text)}`;
const authorId = (t: Raw) => t.legacy?.user_id_str ?? t.core?.user_results?.result?.rest_id;
const replyToUserId = (t: Raw) => t.legacy?.in_reply_to_user_id_str ?? t.reply_to_user_results?.rest_id ?? t.reply_to_user_results?.result?.rest_id;
const replyToStatusId = (t: Raw) => t.legacy?.in_reply_to_status_id_str ?? t.reply_to_results?.rest_id;
const selfReply = (t: Raw) => {
  const to = replyToUserId(t);
  return !!to && to === authorId(t);
};
const quotedResult = (t: Raw) => t.quoted_status_result?.result ?? t.quoted_tweet_results?.result;
const retweetResult = (t: Raw) => t.legacy?.retweeted_status_result ?? t.legacy?.retweeted_status_results;

function withQuote(tweet: Raw, attachments: Attachment[], log: (message: string) => void) {
  const result = post(tweet, attachments);
  const quote = unwrap(quotedResult(tweet));
  if (quote) result.quoted = post(quote, attachments);
  else if (tweet.legacy?.is_quote_status || tweet.quoted_tweet_results) log("Skipped unavailable quoted post");
  return result;
}

function toViewAuthor(a: Author): ViewAuthor {
  return {
    name: a.name,
    handle: a.handle,
    url: a.handle ? `https://x.com/${a.handle}` : undefined,
    avatar: a.avatar?.replace("_normal.", "_bigger."),
    verified: a.verified,
  };
}

function item(wrapper: Raw | undefined, log: (message: string) => void, source: "sync" | "fetch"): Item<Meta> | undefined {
  if (!wrapper) return;
  const repost = retweetResult(wrapper);
  const tweet = repost ? unwrap(repost.result) : wrapper;
  if (!tweet) return;
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...body } = withQuote(tweet, attachments, log);
  const inThread = !!tweet.legacy?.self_thread?.id_str || selfReply(tweet);
  const meta: Meta = { ...body, inThread: inThread || undefined, repostedBy: repost ? author(wrapper) : undefined };
  const article = articleOf(tweet);
  const saved: Item<Meta> = {
    externalId: id,
    url,
    createdAt,
    title: body.article?.title,
    author: byline(body.author),
    creator: toViewAuthor(body.author),
    attachments,
    meta,
    text: unescape(body.text) + (body.quoted ? attributed(body.quoted) : ""),
  };
  if (source === "sync") {
    const truncated = (tweet.legacy?.truncated || tweet.note_tweet) && !tweet.note_tweet?.note_tweet_results?.result?.text;
    if ((article?.title && !article.plain_text) || inThread || replyToStatusId(tweet) || body.replyingTo || truncated) saved.partial = true;
  }
  return saved;
}

function postLink(url: URL) {
  if (!/^https?:$/.test(url.protocol) || !/^(mobile\.)?(x|twitter)\.com$/.test(url.hostname)) return;
  const match = /^\/(\w+)\/status\/(\d+)\/?$/.exec(url.pathname);
  if (match) return { externalId: match[2]!, url: "https://x.com/" + match[1] + "/status/" + match[2] };
}

function checkLogin(page: Page) {
  if (/^\/(i\/flow\/login|login|account\/access)(\/|$)/.test(new URL(page.url()).pathname))
    throw new NeedsAuth("Sign in to X to read saved posts");
}

// Relay removes these streamed results during hydration. Older clients label success "Result.Ok".
function parseTsrPayloadsFromText(text: string): Raw[] {
  const payloads: Raw[] = [];
  for (const [, value] of text.matchAll(/kind:(?:0|"Result\.Ok"),value:("(?:[^"\\]|\\.)*")/g)) {
    try {
      // The outer JavaScript string can use hexadecimal escapes, unlike JSON.
      const inner = JSON.parse(value!.replace(/\\\\|\\x/g, escape => escape === "\\x" ? "\\u00" : escape));
      if (inner.startsWith("{")) payloads.push(JSON.parse(inner));
    } catch {}
  }
  return payloads;
}

async function readPageScripts(page: Page): Promise<string[]> {
  if (typeof page.evaluate !== "function") return [];
  return page.evaluate(() => Array.from(document.scripts, (s) => s.textContent ?? "")).catch(() => []);
}

function viewerFromText(text: string) {
  // Classic X UI: window.__INITIAL_STATE__
  if (text.includes("window.__INITIAL_STATE__=")) {
    try {
      const state = JSON.parse(text.match(/window\.__INITIAL_STATE__=(\{.*?\});window\.__META_DATA__/s)?.[1] ?? "{}");
      const user = state.entities?.users?.entities?.[state.session?.user_id];
      if (user?.name && user?.screen_name) {
        return { name: user.name, handle: "@" + user.screen_name, avatar: user.profile_image_url_https };
      }
    } catch {}
  }
  // Relay X UI (x-web): streamed viewer.user_results payload
  for (const payload of parseTsrPayloadsFromText(text)) {
    const user = payload.data?.viewer?.user_results?.result;
    const name = user?.core?.name ?? user?.legacy?.name;
    const screenName = user?.core?.screen_name ?? user?.legacy?.screen_name;
    if (name && screenName) {
      return { name, handle: "@" + screenName, avatar: user.avatar?.image_url ?? user.legacy?.profile_image_url_https };
    }
  }
  return undefined;
}

async function readDocumentHtml(nav: Response | null | undefined): Promise<string> {
  if (!nav) return "";
  try {
    return await nav.text();
  } catch {
    return "";
  }
}

function extractTimeline(data: Raw | undefined, feedId: string) {
  if (feedId === "bookmarks") return data?.bookmark_timeline_v2?.timeline;
  if (feedId === "likes") return data?.user_result_by_rest_id?.result?.favorites_by_time_timeline_v2?.timeline ?? data?.user?.result?.timeline?.timeline;
  if (feedId === "reposts") return data?.user_result_by_screen_name?.result?.profile_user_reposts_timeline?.timeline ?? data?.user?.result?.timeline?.timeline;
  return data?.user?.result?.timeline?.timeline ?? data?.bookmark_timeline_v2?.timeline;
}

/** A timeline entry that is one of the list's own tweets: not a cursor, an ad or a module. */
const listed = (node: Raw | undefined): node is Raw =>
  !!node && !node.promotedMetadata && !node.promoted_metadata && (node.itemType ?? node.__typename) === "TimelineTweet";

/** The tweets a Bookmarks or Likes timeline lists, skipped the way sync skips them. */
const listedTweets = (timeline: Raw | undefined): Raw[] =>
  (timeline?.instructions ?? []).flatMap((i: Raw) => i.entries ?? []).flatMap((e: Raw) => {
    const node = e.content?.itemContent ?? e.content?.content;
    if (!listed(node)) return [];
    try {
      return unwrap(node.tweet_results?.result) ?? [];
    } catch {
      return [];
    }
  });

const FEED_OPS: Record<string, string[]> = {
  bookmarks: ["Bookmarks", "BookmarkTimeline"],
  likes: ["Likes", "likesQuery"],
  reposts: ["UserRepostsTimeline"],
};

type DetailSource = { article?: Raw; status(): number; json(): Promise<Raw>; response?: Response };

async function openDetail(page: Page, url: string, id: string): Promise<DetailSource> {
  const operations = new Set<string>();
  const seen = () => "GraphQL operations seen: " + ([...operations].join(", ") || "none");
  async function checkSession() {
    if (/^\/(i\/flow\/login|login|account\/access)(\/|$)/.test(new URL(page.url()).pathname)
      || await page.locator('script[src*="/entry-client-logged-out-"]').count()
      || await page.getByTestId("loginButton").isVisible())
      throw new NeedsAuth("X requires sign-in. " + seen());
  }
  const httpPromise = page.waitForResponse(r => {
    const api = new URL(r.url());
    const operation = api.pathname.match(/\/graphql\/[^/]+\/(\w+)$/)?.[1];
    if (operation) operations.add(operation);
    return (api.origin === "https://x.com" || api.origin === "https://api.x.com")
      && operation === "TweetDetail"
      && JSON.parse(api.searchParams.get("variables") ?? "{}").focalTweetId === id;
  });
  // Attach rejection handler immediately so canceling via SSR never causes an unhandled rejection.
  httpPromise.catch(() => {});

  try {
    const nav = await page.goto(url, { waitUntil: "domcontentloaded" });
    await checkSession();
    const html = await readDocumentHtml(nav);
    if (html) {
      const payloads = parseTsrPayloadsFromText(html);
      const ssr = payloads.find((p) => p.data?.threaded_conversation_with_injections_v2)
        ?? payloads.find((p) => p.data?.tweet_result_by_rest_id);
      if (ssr) {
        // X streams the full article separately from the conversation's preview.
        const article = payloads.map(p => p.data?.tweet_result_by_rest_id)
          .find(t => t?.rest_id === id && articleOf(t.result)?.plain_text)?.result.article;
        return { status: () => 200, json: async () => ssr, article };
      }
    }
    const response = await httpPromise;
    return { status: () => response.status(), json: () => response.json(), response };
  } catch (error) {
    if (error instanceof NeedsAuth) throw error;
    await checkSession();
    throw new Error("X expected TweetDetail for the requested post. " + seen());
  }
}

// Only timeline items are replies. Nested tweet results also include quotes and reposts.
async function readDetail(response: Pick<Response, "status" | "json">, id: string, tweets: Map<string, Raw>, ancestors?: Raw[], replyTweets?: Map<string, Raw>) {
  const status = response.status();
  if ([401, 403].includes(status)) throw new NeedsAuth("X requires sign-in");
  if (status === 404) return { unavailable: true, cursors: new Map<string, string>() };
  if (status !== 200) throw new Error(`X TweetDetail: HTTP ${status}, stopped paging`);
  const json = await response.json();
  const errors: Raw[] = json.errors ?? [];
  if (errors.some(e => [32, 89, 215].includes(e.code))) throw new NeedsAuth("X session expired");
  if (errors.some(e => e.code === 88)) throw new Error("X rate limit reached, stopped paging");
  return collectDetail(json, id, tweets, ancestors, replyTweets);
}

function collectDetail(json: Raw, id: string, tweets: Map<string, Raw>, ancestors?: Raw[], replyTweets?: Map<string, Raw>) {
  const cursors = new Map<string, string>();
  const direct = unwrap(json.data?.tweet_result_by_rest_id?.result);
  const instructions = json.data?.threaded_conversation_with_injections_v2?.instructions;
  if (!Array.isArray(instructions)) {
    if (direct) {
      tweets.set(direct.rest_id, direct);
      return { unavailable: false, cursors };
    }
    const errors: Raw[] = json.errors ?? [];
    if (errors.some(e => [144, 179].includes(e.code))) return { unavailable: true, cursors };
    throw new Error(`X detail expected conversation instructions, got data keys [${Object.keys(json.data ?? {})}] and error codes [${errors.map(e => e.code)}]`);
  }
  let unavailable = false;
  let replyCursor: string | undefined;
  function group(items: Raw[], conversation: boolean) {
    let previous: string | undefined;
    for (const entry of items) {
      const entryId: string = entry.entryId ?? entry.entry_id ?? "";
      const node = entry.item?.itemContent ?? entry.item?.content ?? entry.content?.itemContent ?? entry.content?.content;
      const itemType = node?.itemType ?? node?.__typename;
      const cursorType = node?.cursorType ?? node?.cursor_type;
      if (entryId === "tweet-" + id && itemType === "TimelineTombstone") unavailable = true;
      if (cursorType && previous && node.value) cursors.set(previous, node.value);
      if (conversation && previous === id && ["ShowMore", "ShowMoreThreads"].includes(cursorType))
        replyCursor ??= node.value;
      if (!node || node.promotedMetadata || node.promoted_metadata || itemType !== "TimelineTweet") continue;
      if (!node.tweet_results) throw new Error("X detail expected tweet_results, got " + Object.keys(node));
      const tweet = unwrap(node.tweet_results.result);
      if (tweet) {
        tweets.set(tweet.rest_id, tweet);
        if (conversation) replyTweets?.set(tweet.rest_id, tweet);
      } else if (entryId === "tweet-" + id) unavailable = true;
      previous = tweet?.rest_id;
    }
  }
  for (const instruction of instructions) {
    for (const entry of instruction.entries ?? []) {
      const entryId: string = entry.entryId ?? entry.entry_id ?? "";
      const content = entry.content;
      const cursor = content?.itemContent ?? content?.content ?? content;
      const cursorType = cursor?.cursorType ?? cursor?.cursor_type;
      if (["Bottom", "ShowMore", "ShowMoreThreads"].includes(cursorType) && cursor.value)
        replyCursor ??= cursor.value;
      group(content?.items ?? [entry], /^(tweet|conversationthread)-/.test(entryId));
      const matchedId = /^tweet-(\d+)$/.exec(entryId)?.[1];
      const ancestor = matchedId && tweets.get(matchedId);
      // A standalone article payload can precede the focal timeline entry.
      if (ancestor && !(replyTweets ?? tweets).has(id)) ancestors?.push(ancestor);
    }
    const moduleItems = instruction.moduleItems ?? instruction.module_items;
    const moduleEntryId: string | undefined = instruction.moduleEntryId ?? instruction.module_entry_id;
    if (moduleItems) group(moduleItems, !moduleEntryId || moduleEntryId.startsWith("conversationthread-"));
  }
  if (direct && !tweets.has(direct.rest_id)) tweets.set(direct.rest_id, direct);
  return { unavailable, cursors, replyCursor };
}

async function readCursor(page: Page, response: Response, cursor: string, id: string, tweets: Map<string, Raw>, replyTweets?: Map<string, Raw>) {
  const api = new URL(response.url());
  const variables = JSON.parse(api.searchParams.get("variables")!);
  api.searchParams.set("variables", JSON.stringify({ ...variables, cursor }));
  const more = await page.request.get(api.href, { headers: response.request().headers(), maxRedirects: 0 });
  try { return await readDetail(more, id, tweets, undefined, replyTweets); }
  finally { await more.dispose(); }
}

function chain(focal: Raw, tweets: Map<string, Raw>) {
  const owner = authorId(focal);
  if (!owner) throw new Error("X detail expected author ID, got none");
  const own = [...tweets.values()].filter(t => authorId(t) === owner);
  const posts = [focal];
  let parent: Raw | undefined;
  while ((parent = own.find(t => t.rest_id === replyToStatusId(posts[0]!))) && !posts.includes(parent)) posts.unshift(parent);
  let child: Raw | undefined;
  while ((child = own.find(t => replyToStatusId(t) === posts.at(-1)!.rest_id)) && !posts.includes(child)) posts.push(child);
  return posts;
}

function mixedAuthors(focal: Raw, ancestors: Raw[]) {
  return ancestors.some(t => authorId(t) !== authorId(focal)) || (!!replyToUserId(focal) && !selfReply(focal));
}

function addConversation(saved: Item<Meta>, focal: Raw, posts: Raw[], ancestors: Raw[], replyTweets: Map<string, Raw>, more: boolean, log: (message: string) => void) {
  const mixed = mixedAuthors(focal, ancestors);
  if (mixed) posts = posts.slice(posts.indexOf(focal));
  const meta = saved.meta!;
  meta.threadIndex = posts.findIndex(t => t.rest_id === focal.rest_id);
  const related = (t: Raw) => {
    const p = withQuote(t, saved.attachments!, log);
    saved.text += attributed(p) + (p.quoted ? attributed(p.quoted) : "");
    return p;
  };
  meta.thread = posts.filter(t => t.rest_id !== focal.rest_id).map(related);
  if (mixed) meta.parents = ancestors.map(related);
  if (meta.thread.length) meta.inThread = true;
  meta.moreReplies = more;
  const threadIds = new Set([focal.rest_id, ...posts.map(t => t.rest_id), ...ancestors.map(t => t.rest_id)]);
  const children = Map.groupBy(
    [...replyTweets.values()].filter(t => !threadIds.has(t.rest_id)),
    t => replyToStatusId(t),
  );
  const saveReply = (t: Raw): Post => {
    const reply = withQuote(t, saved.attachments!, log);
    const nested = children.get(t.rest_id);
    if (nested) reply.replies = nested.map(saveReply);
    return reply;
  };
  meta.replies = [...threadIds].flatMap(id => children.get(id) ?? []).map(saveReply);
}

// ---- views ----

type ViewMode = "card" | "detail";
type Part = Post & { quoted?: Post }; // parents and thread parts may quote a post
const MEDIA_LINK = /\/status\/\d+\/(photo|video)\/\d+$/;

const web = (url?: string) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const shortUrl = (url: string) => {
  const chars = [...url.replace(/^https?:\/\/(www\.)?/i, "")];
  return chars.length > 32 ? chars.slice(0, 31).join("") + "…" : chars.join("");
};

/** The text with its entities linked, minus what X itself hides: a reply's leading @mentions, and media, quote and card links at the end. */
function textRuns(p: Post, card?: string, quoted?: string): TextRun[] | undefined {
  const blank = (from: number, to: number) => !p.text.slice(from, to).trim();
  let start = 0, end = p.text.length;
  for (const e of p.entities) {
    if (!p.replyingTo || e.kind !== "mention" || !blank(start, e.start)) break;
    start = e.end;
  }
  for (const e of p.entities.toReversed()) {
    const hidden = MEDIA_LINK.test(e.url) || e.url === card || (quoted && e.url.includes(`/status/${quoted}`));
    if (e.start < start || !hidden || !blank(e.end, end)) break;
    end = e.start;
  }
  while (start < end && /\s/.test(p.text[start]!)) start++;
  while (end > start && /\s/.test(p.text[end - 1]!)) end--;
  // Relay tweets omit the quote/media t.co permalink from url_entities; strip a bare trailing t.co link when media or a quote is attached.
  if (p.media.length || quoted || card) {
    const lastEntityEnd = p.entities.reduce((max, e) => (e.end <= end ? Math.max(max, e.end) : max), start);
    const tail = p.text.slice(lastEntityEnd, end);
    const m = /(?:^|\s)https:\/\/t\.co\/[A-Za-z0-9]+$/.exec(tail);
    if (m) end = lastEntityEnd + m.index;
    while (end > start && /\s/.test(p.text[end - 1]!)) end--;
  }
  if (start === end) return;
  const runs: TextRun[] = [];
  let at = start;
  for (const e of p.entities) {
    if (e.start < at || e.end > end) continue;
    const before = unescape(p.text.slice(at, e.start));
    if (before) runs.push(before);
    const label = unescape(p.text.slice(e.start, e.end));
    const href = web(e.url);
    runs.push(href ? { text: e.kind === "link" ? shortUrl(label) : label, url: href } : label);
    at = e.end;
  }
  const tail = unescape(p.text.slice(at, end));
  if (tail) runs.push(tail);
  return runs.length ? runs : undefined;
}

function headerBlock(p: Post, view: ViewMode, quoted: boolean, threadCue?: number | boolean): Block {
  const showTime = !!(p.createdAt && (quoted || view === "card"));
  return {
    kind: "header",
    author: toViewAuthor(p.author),
    badge: threadCue ? (typeof threadCue === "number" ? `Thread · ${threadCue}` : "Thread") : undefined,
    time: showTime ? p.createdAt : undefined,
    timeUrl: showTime && quoted ? p.url : undefined,
  };
}

function mediaBlock(p: Post, b: Bookmark<Meta>, view: ViewMode): Block | undefined {
  if (!p.media.length) return;
  const shown = view === "card" ? p.media.slice(0, 4) : p.media;
  const items: MediaItem[] = shown.map((m) => {
    const a = b.attachments[m.attachment];
    const width = m.width ?? a?.width;
    const height = m.height ?? a?.height;
    const gif = m.type === "animated_gif";
    if (m.type === "photo") {
      return {
        type: "image",
        src: a ? mediaSrc(a) : undefined,
        alt: m.alt ?? a?.alt,
        width,
        height,
        url: view === "detail" ? a?.url : undefined,
      };
    }
    const saved = view === "detail" && !!a?.path;
    return {
      type: "video",
      src: saved ? mediaSrc(a!) : undefined,
      poster: m.poster ?? a?.poster,
      alt: m.alt ?? a?.alt,
      width,
      height,
      badge: gif ? "GIF" : m.durationMs ? formatDuration(Math.round(m.durationMs / 1000)) : undefined,
      playAttachment: saved ? undefined : view === "detail" && a && a.url !== p.url ? m.attachment : "",
      url: a?.url === p.url ? p.url : undefined,
      loop: gif || undefined,
      muted: gif || undefined,
    };
  });
  return {
    kind: "media",
    items,
    layout: view === "detail" && shown.length > 4 ? "gallery" : "grid",
  };
}

function linkCardBlock(card: NonNullable<Post["card"]>, view: ViewMode): Block | undefined {
  const href = web(card.url);
  if (!href || !(card.title || card.image)) return;
  const domain = href.replace(/^https?:\/\/(www\.)?([^/?#]+).*$/i, "$2");
  return {
    kind: "link-card",
    url: href,
    title: card.title ?? domain,
    domain,
    description: view === "detail" ? card.description : undefined,
    image: card.image,
  };
}

function contentBlocks(p: Part, b: Bookmark<Meta>, view: ViewMode, header?: Block): Block[] {
  if (p.article) {
    const { title, preview, cover, body } = p.article;
    const image = cover == null ? undefined : b.attachments[cover];
    const src = image && mediaSrc(image);
    if (view === "card" || p.id !== b.externalId)
      return blocks(header, { kind: "link-card", title, image: src, description: preview, domain: "Article", url: p.id === b.externalId ? "" : p.url });
    return blocks(
      { kind: "custom", html: html`<div class="x-headline">${src && html`<img src="${src}" alt="">`}<h1 dir="auto">${title}</h1></div>` },
      header,
      body ? { kind: "custom", html: renderArticle(body, b.attachments) }
        : { kind: "text", content: p.text.slice(title.length).trim() },
    );
  }
  // Some cards only know their t.co link; X builds the card from the post's last link.
  const last = p.entities.findLast((e) => e.kind === "link" && !MEDIA_LINK.test(e.url))?.url;
  const card = p.card && { ...p.card, url: p.card.url?.startsWith("https://t.co/") ? (last ?? p.card.url) : p.card.url };
  const runs = textRuns(p, card?.url, p.quoted?.id);
  return blocks(
    header,
    runs && { kind: "text", content: runs, lang: p.language },
    mediaBlock(p, b, view),
    !p.media.length && card && linkCardBlock(card, view),
    p.poll && { kind: "poll", options: p.poll.options, footer: p.poll.footer },
    p.quoted && {
      kind: "quote",
      view: {
        blocks: contentBlocks(p.quoted, b, view, headerBlock(p.quoted, view, true)),
      },
    },
  );
}

function metricsBlock(p: Post, collections: string[]): Block | undefined {
  const items: MetricItem[] = [];
  const specs = [
    ["replies", "reply", "Replies", undefined],
    ["reposts", "repost", "Reposts", "green"],
    ["likes", "heart", "Likes", "red"],
    ["bookmarks", "bookmark", "Bookmarks", "blue"],
    ["views", "eye", "Views", undefined],
  ] as const;
  for (const [key, icon, label, activeTone] of specs) {
    const n = p.counts[key];
    if (n == null) continue;
    const active = collections.includes(label);
    items.push({
      icon,
      value: n,
      label,
      active: active || undefined,
      tone: active ? activeTone : undefined,
    });
  }
  return items.length ? { kind: "metrics", items } : undefined;
}

function replyNode(r: Post, b: Bookmark<Meta>): CommentNode {
  return {
    id: r.id,
    author: r.author.handle ? `${r.author.name} (@${r.author.handle})` : r.author.name,
    authorUrl: r.author.handle ? `https://x.com/${r.author.handle}` : undefined,
    avatar: r.author.avatar?.replace("_normal.", "_bigger."),
    time: r.createdAt || undefined,
    timeUrl: r.url,
    blocks: blocks(...contentBlocks(r, b, "detail"), metricsBlock(r, [])),
    replies: r.replies?.map((child) => replyNode(child, b)),
  };
}


const FEEDS = [
  { id: "bookmarks", name: "Bookmarks", icon: "bookmark" },
  { id: "likes", name: "Likes", icon: "heart" },
  { id: "reposts", name: "Reposts", icon: "repost" },
] as const;

const GRAPHQL_HOST = "^(api\\.)?(x|twitter)\\.com$";
const operation = (url: string) => new URL(url).pathname.match(/\/graphql\/[^/]+\/(\w+)$/)?.[1];
// Classic and Relay use different operation names and variable casing.
const MUTATIONS: Record<string, [feed: string, added: boolean]> = {
  CreateBookmark: ["bookmarks", true],
  BookmarkAdd: ["bookmarks", true],
  DeleteBookmark: ["bookmarks", false],
  BookmarkDelete: ["bookmarks", false],
  FavoriteTweet: ["likes", true],
  intentModalFavoriteMutation: ["likes", true],
  UnfavoriteTweet: ["likes", false],
  likeButtonControlUnfavoriteMutation: ["likes", false],
  CreateRetweet: ["reposts", true],
  useRetweetMutation: ["reposts", true],
  intentModalRetweetMutation: ["reposts", true],
  repostQuotedPostMutation: ["reposts", true],
  DeleteRetweet: ["reposts", false],
  retweetButtonUnretweetMutation: ["reposts", false],
};

/** Every tweet in a GraphQL response, wherever X nested it. */
function tweetsIn(node: unknown, out: Raw[] = [], depth = 0): Raw[] {
  if (!node || typeof node !== "object" || depth > 40) return out;
  if (Array.isArray(node)) {
    for (const n of node) tweetsIn(n, out, depth + 1);
    return out;
  }
  const o = node as Raw;
  // Relay can return the tweet directly or under a query-specific result field.
  if (o.rest_id && o.core?.user_results && (o.legacy || o.details)) {
    out.push(o);
    return out;
  }
  for (const value of Object.values(o)) if (value && typeof value === "object") tweetsIn(value, out, depth + 1);
  return out;
}

// A blob URL only works in X's tab. Keep its poster and link back to the post until a feed supplies the MP4.
function previewMedia(target: Element, url: string) {
  const attachments: Attachment[] = [];
  const media: Media[] = [];
  for (const el of target.querySelectorAll<HTMLVideoElement | HTMLImageElement>('video, img[src*="pbs.twimg.com/media/"], img[src*="_video_thumb/"]')) {
    if (el.closest('article, [role="link"], [data-testid="card.wrapper"]') !== target) continue;
    const src = el.currentSrc || el.src;
    const preview = el instanceof HTMLVideoElement ? el.poster : src;
    const photo = preview.startsWith("https://pbs.twimg.com/media/");
    const poster = preview.startsWith("https://pbs.twimg.com/") ? preview : undefined;
    const mp4 = /^https:\/\/video\.twimg\.com\/.*\.mp4(?:\?|$)/.test(src) ? src : undefined;
    if (!poster && !mp4) continue;
    const existing = poster && attachments.find(a => a.poster === poster || a.url === poster);
    if (existing) {
      if (mp4) existing.url = mp4;
      continue;
    }
    media.push({ attachment: attachments.length, type: photo ? "photo" : "video" });
    attachments.push(photo ? { type: "image", url: preview } : { type: "video", url: mp4 ?? url, poster });
  }
  return { attachments, media };
}

/** Passive capture: what you bookmark, like and repost on x.com, filed as you do it, with the same parser sync uses. */
export const capture = defineCapture<Meta>({
  cacheSize: 100,
  matches: ["https://x.com/*", "https://twitter.com/*", "https://mobile.x.com/*"],
  feeds: [...FEEDS],
  backfill: [
    { feed: "bookmarks", url: "https://x.com/i/bookmarks", hint: "Scroll to the end once to back up older bookmarks" },
    { feed: "likes", url: "https://x.com/", hint: "Open your profile's Likes tab and scroll to back up older likes" },
  ],
  // The first rule a response matches wins, so the catch-all for sightings comes last.
  responses: [
    { id: "mutation", host: GRAPHQL_HOST, path: `/graphql(?:/[^/]+/(${Object.keys(MUTATIONS).join("|")}))?$`, method: ["POST"], requestBody: ["operationName", "variables"] },
    { id: "bookmarks", host: GRAPHQL_HOST, path: `/graphql/[^/]+/(${FEED_OPS.bookmarks!.join("|")})$` },
    { id: "likes", host: GRAPHQL_HOST, path: `/graphql/[^/]+/(${FEED_OPS.likes!.join("|")})$` },
    { id: "graphql", host: GRAPHQL_HOST, path: "/graphql/[^/]+/\\w+$" },
  ],
  reconcile(stored, fresh) {
    const old = stored.meta;
    const next = fresh.meta;
    if (!old?.author) return fresh;
    if (next?.capturePreview && !old.capturePreview) {
      const changed = Object.entries(next.counts).some(([key, value]) => old.counts?.[key as keyof Post["counts"]] !== value);
      return changed ? { ...stored, meta: { ...old, counts: { ...old.counts, ...next.counts } } } : stored;
    }
    if (old.capturePreview) {
      if (!next?.capturePreview) return fresh;
      if (old.media.length !== next.media.length) return old.media.length > next.media.length ? stored : fresh;
      const improved = fresh.attachments?.some((a, i) => {
        const prior = stored.attachments?.[i];
        return (!prior?.poster && a.poster) || (prior?.url === stored.url && a.url !== fresh.url);
      });
      return improved || fresh.text.length > stored.text.length ? fresh : stored;
    }
    if (!next?.author) return stored;
    const counts = { ...old.counts, ...next.counts };
    // Media offsets in a conversation refer to that snapshot's attachment array.
    const keep = (old.thread?.length ?? 0) > (next.thread?.length ?? 0)
      || (old.parents?.length ?? 0) > (next.parents?.length ?? 0)
      || (old.replies?.length ?? 0) > (next.replies?.length ?? 0)
      || (old.media?.length ?? 0) > (next.media?.length ?? 0)
      || (old.article?.body && !next.article?.body)
      || (old.quoted && !next.quoted)
      || (fresh.partial && !stored.partial && !next.thread);
    const best = keep ? stored : fresh;
    return { ...best, meta: { ...best.meta!, counts } };
  },
  setup(cap) {
    let me: string | undefined;
    const { log } = cap;
    const parsed = (tweets: Raw[]) => tweets.flatMap((t) => { try { return item(t, log, "sync") ?? []; } catch { return []; } });

    let current: { id: string; tweets: Map<string, Raw>; ancestors: Raw[]; replies: Map<string, Raw> } | undefined;
    function remember(json: Raw, id?: string) {
      const data = json?.data;
      for (const tweet of tweetsIn(json).reverse()) {
        const [it] = parsed([tweet]);
        if (!it) continue;
        const state = tweet.legacy ?? tweet;
        const feeds = [];
        if (state.bookmarked === true || tweet.viewer?.bookmarked === true) feeds.push("bookmarks");
        if (state.favorited === true || tweet.viewer?.favorited === true) feeds.push("likes");
        if (state.retweeted === true || tweet.viewer?.retweeted === true) feeds.push("reposts");
        if (feeds.length || it.externalId !== id || !data?.threaded_conversation_with_injections_v2) cap.seen(it, false, feeds);
      }
      if (!id || !(data?.threaded_conversation_with_injections_v2 || data?.tweet_result_by_rest_id)) return;
      if (current?.id !== id) current = { id, tweets: new Map(), ancestors: [], replies: new Map() };
      const { tweets, ancestors, replies } = current;
      const detail = collectDetail(json, id, tweets, ancestors, replies);
      const focal = tweets.get(id);
      if (!focal) return;
      const article = data.tweet_result_by_rest_id?.result;
      if (article?.rest_id === id && articleOf(article)?.plain_text) focal.article = article.article;
      const saved = item(focal, log, "sync");
      if (!saved) return;
      addConversation(saved, focal, chain(focal, tweets), ancestors, replies, !!detail.replyCursor, log);
      cap.seen(saved, true);
    }

    // Likes that arrived before the page named its account wait for it.
    const waiting: (() => void)[] = [];
    const identify = (who: { handle: string; name?: string; avatar?: string }) => {
      const handle = who.handle.replace(/^@/, "");
      if (handle.toLowerCase() === me) return;
      if (me) current = undefined;
      me = handle.toLowerCase();
      cap.identify({ ...who, handle: "@" + handle });
      waiting.splice(0).forEach((run) => run());
    };

    cap.observe('a[data-testid="AppTabBar_Profile_Link"], nav a[aria-label="Profile"]', (link) => {
      const handle = link.getAttribute("href")?.match(/^\/(\w+)$/)?.[1];
      if (handle) identify({ handle });
    });

    // A feed response can precede the post scrolling into view by many screens.
    if (typeof IntersectionObserver !== "undefined") {
      const visible = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          const link = target.querySelector<HTMLAnchorElement>('a[href*="/status/"]:has(time), a[href*="/status/"][data-base-ui-tooltip-trigger], a[href*="/status/"][id$="-time"]');
          if (!link) continue;
          const url = new URL(link.href, location.href);
          const post = postLink(url);
          if (!post) continue;
          const handle = url.pathname.split("/")[1]!;
          const text = target.querySelector('[data-testid="tweetText"], [lang]')?.textContent || post.url;
          const name = target.querySelector(`a[href="/${handle}"]:not(:empty)`)?.textContent?.trim();
          const author = { name: name || handle, handle, verified: false };
          const { attachments, media } = previewMedia(target, post.url);
          const feeds = [];
          const counts: Post["counts"] = {};
          for (const [feed, test, label] of [["likes", "unlike", "Like"], ["bookmarks", "removeBookmark", "Bookmark"], ["reposts", "unretweet", "Repost"]] as const) {
            const button = target.querySelector(`button[aria-pressed][aria-label*="${label}" i]`);
            if (button?.getAttribute("aria-pressed") === "true" || target.querySelector(`[data-testid="${test}"]`)) feeds.push(feed);
            const number = button?.getAttribute("aria-label")?.match(/^([0-9]+(?:,[0-9]{3})*)\s/);
            if (number) counts[feed] = Number(number[1]!.replaceAll(",", ""));
          }
          cap.visible({
            ...post, text, author: byline(author), partial: true, attachments,
            meta: { author, text, entities: [], media, counts, capturePreview: true },
          }, target, feeds);
        }
      });
      cap.observe("article", article => visible.observe(article));
      // Players can mount after the article has already entered the viewport.
      cap.observe("video, img[src*='_video_thumb/']", el => {
        const article = el.closest("article");
        if (!article) return;
        visible.unobserve(article);
        visible.observe(article);
      });
    }

    // X's Relay client streams the first page of a feed, and who is signed in, into inline scripts it removes again
    // during hydration, the same payloads sync reads from the page's HTML.
    cap.observe("script", (script) => {
      const text = script.textContent ?? "";
      const viewer = viewerFromText(text);
      if (viewer) identify(viewer);
      if (!text.includes("Result.Ok") && !text.includes("kind:0")) return;
      const page = location.pathname.toLowerCase();
      const feed = page === "/i/bookmarks" ? "bookmarks" : page.endsWith("/likes") ? "likes" : undefined;
      if (!feed) {
        const id = postLink(new URL(location.href))?.externalId;
        for (const payload of parseTsrPayloadsFromText(text)) remember(payload, id);
        return;
      }
      const items = parseTsrPayloadsFromText(text).flatMap((payload) => parsed(listedTweets(extractTimeline(payload.data, feed))));
      if (!items.length) return;
      // A Likes page is yours only on your own profile; the page is the only owner a server-rendered list names.
      const file = () => {
        const own = feed === "bookmarks" || page === `/${me}/likes`;
        for (const it of items) own ? cap.save(feed, it) : cap.seen(it);
      };
      if (feed === "bookmarks" || me) file();
      else waiting.push(file);
    });

    cap.onResponse("mutation", (res) => {
      if (res.status !== 200) return;
      const request = res.requestJson() as Raw | undefined;
      const op = operation(res.url) ?? request?.operationName;
      const body = res.json() as Raw | undefined;
      // Relay also sends Home queries to the bare POST /graphql endpoint.
      if (!Object.hasOwn(MUTATIONS, op)) {
        if (body?.data) remember(body, request?.variables?.focalTweetId ?? request?.variables?.tweetId);
        return;
      }
      if (!body?.data || body.errors?.length) return;
      const [feed, added] = MUTATIONS[op]!;
      const vars = request?.variables;
      const id = String(vars?.tweetId ?? vars?.source_tweet_id ?? vars?.tweet_id ?? "");
      if (!/^\d+$/.test(id)) return;
      if (added) cap.saveRef(feed, id, `https://x.com/i/status/${id}`);
      else cap.unsave(feed, id);
    });

    cap.onResponse("bookmarks", (res) => {
      if (res.status !== 200) return;
      for (const saved of parsed(listedTweets(extractTimeline((res.json() as Raw)?.data, "bookmarks")))) cap.save("bookmarks", saved);
    });

    // Only your own Likes list holds your likes; anyone else's is a sighting. The request names whose list it is, and the
    // twid cookie names you; where either is missing, the page you're on decides, once the page has named your account.
    const ownId = () => decodeURIComponent(document.cookie.match(/(?:^|;\s*)twid=([^;]+)/)?.[1] ?? "").match(/u=(\d+)/)?.[1];
    const variables = (url: string) => {
      try {
        return JSON.parse(new URL(url).searchParams.get("variables") ?? "{}");
      } catch {
        return undefined;
      }
    };
    cap.onResponse("likes", (res) => {
      if (res.status !== 200) return;
      const items = parsed(listedTweets(extractTimeline((res.json() as Raw)?.data, "likes")));
      const owner = String(variables(res.url)?.userId ?? "");
      const mine = ownId();
      const page = location.pathname.toLowerCase();
      const file = () => {
        const own = owner && mine ? owner === mine : page === `/${me}/likes`;
        for (const it of items) own ? cap.save("likes", it) : cap.seen(it);
      };
      if ((owner && mine) || me) file();
      else waiting.push(file);
    });

    cap.onResponse("graphql", (res) => {
      if (res.status !== 200) return;
      const vars = variables(res.url);
      const id = vars?.focalTweetId ?? vars?.tweetId ?? postLink(new URL(location.href))?.externalId;
      remember(res.json() as Raw, id);
    });
  },
});

export default definePlugin<Meta>({
  id: "x",
  name: "X",
  loginUrl: "https://x.com/home",
  css: `
.x-headline img { aspect-ratio: 5 / 2; margin-bottom: 1.5rem; }
.x-headline h1 { font-size: 1.75rem; line-height: 1.16; font-weight: 750; letter-spacing: -.025em; text-wrap: balance; }
.reader-body { max-width: none; font-size: 1rem; line-height: 1.6; margin-top: 1rem; }
.reader-body p { white-space: pre-wrap; }
.reader-body :is(h2,h3) + p { margin-top: .5em; }
.reader-body figure { margin-block: 1.5em; }
.reader-body figcaption { margin-top: .5em; text-align: center; font-size: .875em; color: var(--muted-foreground); }
.reader-body aside { border: 1px solid var(--border); border-radius: 1rem; padding: .875rem; }
.reader-body aside > a:first-child { color: inherit; font-weight: 650; text-decoration: none; }
.reader-body aside > * + * { margin-top: .5em; }
.reader-body math { max-width: 100%; overflow-x: auto; }
`,
  full: ["Whole threads", "The post being replied to", "Quoted posts", "Full text of long posts"],
  // The page's bootstrap state (classic __INITIAL_STATE__ or Relay TSR stream) names the signed-in user.
  async whoami({ page }) {
    const nav = await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
    checkLogin(page);
    const html = await readDocumentHtml(nav);
    return viewerFromText(html) ?? viewerFromText((await readPageScripts(page)).join("\n"));
  },
  match(url) {
    return postLink(url);
  },
  async read(url) {
    const link = postLink(url);
    if (!link) return;
    const meta: Meta = { author: { name: "", handle: "", verified: false }, text: "", entities: [], media: [], counts: {} };
    return { ...link, text: "", meta };
  },
  async fetch({ page, log }, url, opts = {}) {
    const link = postLink(url);
    if (!link) return;
    const initial = await openDetail(page, link.url, link.externalId);
    let response = initial;
    const tweets = new Map<string, Raw>();
    const ancestors: Raw[] = [];
    const replyTweets = new Map<string, Raw>();
    let detail = await readDetail(response, link.externalId, tweets, ancestors, replyTweets);
    const focal = tweets.get(link.externalId);
    if (!focal) {
      if (detail.unavailable) return;
      throw new Error(`X TweetDetail expected focal post or tombstone, got ${tweets.size} other posts`);
    }
    if (initial.article) focal.article = initial.article;
    const saved = item(focal, log, "fetch");
    if (!saved) return;
    if (saved.meta?.article) {
      const rich = await readArticle(page, link.url).catch(error => log("X article body: " + error));
      if (rich?.content) {
        saved.meta.article.body = rich.content;
        saved.attachments!.push(...(rich.attachments ?? []));
      } else saved.partial = true;
    }
    const replyCursor = detail.replyCursor;
    let posts = chain(focal, tweets);
    const mixed = mixedAuthors(focal, ancestors);
    const visited = new Set([link.externalId]);
    const usedCursors = new Set<string>();
    const pause = () => page.waitForTimeout(1200 + Math.random() * 800);
    for (let reads = 1; ; reads++) {
      const first = posts[0]!;
      const missingParent = !mixed && selfReply(first) && replyToStatusId(first);
      const tip = posts.at(-1)!;
      const cursor = response.response ? detail.cursors.get(tip.rest_id) : undefined;
      const next = missingParent && !visited.has(missingParent) ? missingParent : undefined;
      if ((!cursor || usedCursors.has(cursor)) && !next) break;
      if (posts.length >= 50 || reads >= 12) {
        log(`X thread stopped at ${posts.length} discovered posts after ${reads} detail reads`);
        break;
      }
      await pause();
      if (cursor && response.response && !usedCursors.has(cursor)) {
        usedCursors.add(cursor);
        detail = await readCursor(page, response.response, cursor, link.externalId, tweets, replyTweets);
      } else if (next) {
        visited.add(next);
        response = await openDetail(page, "https://x.com/i/status/" + next, next);
        detail = await readDetail(response, next, tweets);
      } else {
        break;
      }
      posts = chain(focal, tweets);
    }
    const more = replyCursor && !usedCursors.has(replyCursor);
    if (opts.replies && more) {
      await pause();
      if (initial.response) {
        await readCursor(page, initial.response, replyCursor, link.externalId, new Map(), replyTweets);
      } else if (typeof page.evaluate === "function") {
        // Relay SSR loaded page 1 from HTML; scrolling triggers api.x.com/graphql/.../TweetDetail for the next reply page.
        const nextDetail = page.waitForResponse((r) => {
          const api = new URL(r.url());
          return (api.origin === "https://x.com" || api.origin === "https://api.x.com")
            && /\/graphql\/[^/]+\/TweetDetail$/.test(api.pathname);
        }, { timeout: 6000 }).catch(() => undefined);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const resp = await nextDetail;
        if (resp) await readDetail(resp, link.externalId, new Map(), undefined, replyTweets);
      }
    }
    addConversation(saved, focal, posts, ancestors, replyTweets, !!more && !opts.replies, log);
    return saved;
  },
  feeds: () => [...FEEDS],
  async *sync({ page, account, log }, feed) {
    const reposts = feed.id === "reposts";
    const operations = FEED_OPS[feed.id] ?? [feed.name];
    let owner: string | undefined;
    let path = "/i/bookmarks";
    if (feed.id !== "bookmarks") {
      const findHandle = async (html = "") => {
        const known = account.identity?.handle?.replace(/^@/, "");
        if (known && /^\w+$/.test(known)) return known;
        const fromHtml = html ? viewerFromText(html)?.handle?.replace(/^@/, "") : undefined;
        if (fromHtml && /^\w+$/.test(fromHtml)) return fromHtml;
        const fromScripts = viewerFromText((await readPageScripts(page)).join("\n"))?.handle?.replace(/^@/, "");
        if (fromScripts && /^\w+$/.test(fromScripts)) return fromScripts;
        const profile = page.getByTestId("AppTabBar_Profile_Link");
        if (await profile.count()) {
          const href = await profile.getAttribute("href").catch(() => null);
          if (href && /^\/\w+$/.test(href)) return href.slice(1);
        }
        return undefined;
      };
      let handle = await findHandle();
      if (!handle) {
        const nav = await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
        checkLogin(page);
        handle = await findHandle(await readDocumentHtml(nav));
      }
      if (!handle) {
        checkLogin(page);
        throw new Error("X profile handle missing (neither account identity, Relay viewer, nor AppTabBar_Profile_Link found)");
      }
      owner = handle.toLowerCase();
      path = "/" + handle + "/" + feed.id;
    }
    const queue: Response[] = [];
    const collect = (r: Response) => {
      const url = new URL(r.url());
      if (
        (url.hostname === "x.com" || url.hostname === "api.x.com")
        && url.pathname.includes("/graphql/")
        && operations.some((op) => url.pathname.endsWith("/" + op))
      ) {
        queue.push(r);
      }
    };
    page.on("response", collect);
    const seen = new Set<string>();
    const cursors = new Set<string>();
    try {
      const nav = await page.goto("https://x.com" + path, { waitUntil: "domcontentloaded" });
      checkLogin(page);
      const navHtml = await readDocumentHtml(nav);
      let ssrPage1 = navHtml
        ? parseTsrPayloadsFromText(navHtml).find((p) => Array.isArray(extractTimeline(p.data, feed.id)?.instructions))
        : undefined;
      for (let n = 1; ; n++) {
        const deadline = Date.now() + 30000;
        let json: Raw | undefined;
        let headers: Record<string, string> = {};
        if (n === 1 && ssrPage1) {
          json = ssrPage1;
          ssrPage1 = undefined;
        }
        while (!json) {
          checkLogin(page);
          if (queue.length) {
            const response = queue.shift()!;
            const status = response.status();
            if (status === 401 || status === 403) throw new NeedsAuth("X requires sign-in");
            if (!response.ok()) throw new Error(`X ${feed.name}: HTTP ${status}, stopped paging`);
            json = await response.json();
            headers = response.headers();
            break;
          }
          if (Date.now() > deadline) throw new Error(`X ${feed.name}: no timeline response for page ${n}`);
          if (n > 1) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await page.waitForTimeout(400);
        }
        if (!json) throw new Error(`X ${feed.name}: no timeline response for page ${n}`);
        const errors: Raw[] = json.errors ?? [];
        if (errors.some(e => [32, 89, 215].includes(e.code))) throw new NeedsAuth("X session expired");
        if (errors.some(e => e.code === 88)) throw new Error("X rate limit reached, stopped paging");
        const timeline = extractTimeline(json.data, feed.id);
        if (!Array.isArray(timeline?.instructions))
          throw new Error(`X ${operations.join("/")}: expected timeline instructions, got ${typeof timeline?.instructions} (data keys: ${Object.keys(json.data ?? {})})`);
        let bottom: string | undefined, recognized = false, entries = 0;
        for (const instruction of timeline.instructions) {
          const insType = instruction.type ?? instruction.__typename;
          if (insType === "TimelineTerminateTimeline") recognized = true;
          if (!Array.isArray(instruction.entries)) continue;
          recognized = true;
          for (const entry of instruction.entries) {
            const c = entry.content;
            const cursorType = c?.cursorType ?? c?.cursor_type;
            if (cursorType === "Bottom") bottom = c.value;
            if (cursorType) continue;
            entries++;
            const node = c?.itemContent ?? c?.content;
            const itemType = node?.itemType ?? node?.__typename;
            if (!listed(node)) {
              log("Skipped X timeline entry: " + (itemType ?? c?.entryType ?? c?.__typename));
              continue;
            }
            if (reposts && !node.tweet_results)
              throw new Error(`X ${operations.join("/")}: expected tweet_results, got fields ${Object.keys(node)}`);
            const wrapper = unwrap(node.tweet_results?.result);
            if (reposts && wrapper) {
              const repost = retweetResult(wrapper);
              if (!repost || author(wrapper).handle.toLowerCase() !== owner) {
                log("Skipped non-owner repost or ordinary post");
                continue;
              }
              const original = unwrap(repost.result);
              if (original && author(original).handle.toLowerCase() === owner) {
                log("Skipped owner's self-repost");
                continue;
              }
            }
            const saved = item(wrapper, log, "sync");
            if (!saved) { log("Skipped unavailable X post"); continue; }
            if (seen.has(saved.externalId)) continue;
            seen.add(saved.externalId);
            yield saved;
          }
        }
        if (!recognized) throw new Error("Unrecognized X timeline instructions");
        log(`${feed.name} page ${n}: ${seen.size} distinct`);
        if (!bottom || !entries) return;
        if (cursors.has(bottom)) throw new Error("X repeated a pagination cursor");
        cursors.add(bottom);
        const remaining = Number(headers["x-rate-limit-remaining"]);
        const resetMs = Number(headers["x-rate-limit-reset"]) * 1000 - Date.now();
        const quotaDelay = remaining >= 0 && resetMs > 0 ? resetMs / Math.max(1, remaining) : 0;
        await page.waitForTimeout(Math.max(quotaDelay, 1200) + Math.random() * 800);
      }
    } finally {
      page.off("response", collect);
    }
  },
  render(b, view): View {
    const m = b.meta as Meta & { parents?: Part[]; thread?: Part[] };
    if (!m?.author) {
      return {
        blocks: blocks(
          b.title && { kind: "title", text: b.title },
          b.text && { kind: "text", content: b.text, clamp: view === "card" ? 8 : undefined },
        ),
      };
    }
    const p: Part = { ...m, id: b.externalId, url: b.url, createdAt: b.createdAt ?? "" };
    const detail = view === "detail";
    const at = Math.min(Math.max(m.threadIndex ?? 0, 0), m.thread?.length ?? 0);
    const threadPosts = detail && m.thread?.length ? [...m.thread.slice(0, at), p, ...m.thread.slice(at)] : undefined;
    const parents = detail ? (m.parents ?? []).filter((q) => !m.thread?.some((t) => t.id === q.id)) : [];
    const replyTo = !parents.length && m.replyingTo !== m.author.handle && m.replyingTo ? m.replyingTo : undefined;

    const contextBlocks = blocks(
      m.repostedBy && {
        kind: "context",
        icon: "repost",
        text: `${m.repostedBy.name} reposted`,
        url: m.repostedBy.handle ? `https://x.com/${m.repostedBy.handle}` : undefined,
      },
      replyTo && {
        kind: "context",
        icon: "reply-arrow",
        text: `Replying to @${replyTo}`,
        url: `https://x.com/${replyTo}`,
      },
    );

    const ownActions: ActionItem[] = detail
      ? [
          ...(replyTo ? [{ action: "refresh" as const, icon: "reply-arrow" as const, label: "Show conversation" }] : []),
          ...(!threadPosts && m.inThread ? [{ action: "refresh" as const, icon: "thread" as const, label: "Show thread" }] : []),
          ...(b.partial && !replyTo && !m.inThread ? [{ action: "refresh" as const, icon: "refresh" as const, label: "Load full post" }] : []),
          ...(!m.replies?.length && (m.moreReplies || (!m.replies && m.counts.replies !== 0))
            ? [{ action: "replies" as const, icon: "reply" as const, label: "Show replies" }]
            : []),
        ]
      : [];

    const ownFooter = blocks(
      detail && p.createdAt && { kind: "text", content: formatDateTime(p.createdAt), tone: "muted" },
      metricsBlock(p, b.collections),
      ownActions.length > 0 && { kind: "actions", items: ownActions },
    );

    const repliesBlock = detail && !!m.replies?.length
      ? {
          kind: "comments" as const,
          title: `Replies (${formatCount(m.counts.replies ?? m.replies.length)})`,
          items: m.replies.map((r) => replyNode(r, b)),
        }
      : undefined;

    const moreRepliesBlock = detail && !!m.replies?.length && m.moreReplies
      ? { kind: "actions" as const, items: [{ action: "replies" as const, icon: "reply" as const, label: "Show more replies" }] }
      : undefined;

    if (detail && (parents.length > 0 || threadPosts)) {
      const chainViews: View[] = [
        ...parents.map((q) => ({
          blocks: contentBlocks(q, b, view, headerBlock(q, "card", false)),
        })),
        ...(threadPosts
          ? threadPosts.map((t) => ({
              blocks: blocks(
                ...contentBlocks(t, b, view, headerBlock(t, view, false)),
                ...(t === p ? ownFooter : []),
              ),
            }))
          : [{ blocks: blocks(...contentBlocks(p, b, view, headerBlock(p, view, false)), ...ownFooter) }]),
      ];
      const activeIndex = parents.length + (threadPosts ? threadPosts.indexOf(p) : 0);
      return {
        blocks: blocks(
          ...contextBlocks,
          { kind: "thread", posts: chainViews, activeIndex },
          repliesBlock,
          moreRepliesBlock,
        ),
      };
    }

    const threadCue = !detail && (m.thread?.length ? m.thread.length + 1 : m.inThread);
    return {
      blocks: blocks(
        ...contextBlocks,
        ...contentBlocks(p, b, view, headerBlock(p, view, false, threadCue)),
        ...ownFooter,
        repliesBlock,
        moreRepliesBlock,
      ),
    };
  },
});
