import type { Page, Response } from "playwright-core";
import {
  blocks,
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
  poll?: Poll;
};
export type Meta = Omit<Post, "id" | "url" | "createdAt" | "replies"> & {
  // text is the main post alone. Entity offsets are UTF-16 indices into each post's own text.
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
    verified: !!(user.is_blue_verified || user.verification?.verified || user.legacy?.verified),
  };
}

function richText(tweet: Raw) {
  const note = tweet.note_tweet?.note_tweet_results?.result;
  const source = note?.text ?? tweet.legacy.full_text;
  if (typeof source !== "string") throw new Error("X tweet is missing its text");
  const set = note?.entity_set ?? tweet.legacy.entities ?? {};
  const chars = Array.from(source);
  const spans: (Entity & { label: string })[] = [];
  function add(raw: Raw, kind: Entity["kind"], url: string, label: string) {
    if (raw.indices && url) spans.push({ start: raw.indices[0], end: raw.indices[1], kind, url, label });
  }
  for (const e of [...(set.media ?? []), ...(set.urls ?? [])]) add(e, "link", e.expanded_url ?? e.url, e.expanded_url ?? e.url);
  for (const e of set.user_mentions ?? []) add(e, "mention", "https://x.com/" + e.screen_name, chars.slice(...e.indices).join(""));
  for (const e of set.hashtags ?? []) add(e, "hashtag", "https://x.com/hashtag/" + encodeURIComponent(e.text), chars.slice(...e.indices).join(""));
  for (const e of set.symbols ?? []) add(e, "symbol", "https://x.com/search?q=%24" + encodeURIComponent(e.text), chars.slice(...e.indices).join(""));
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
  const urls = [...(tweet.note_tweet?.note_tweet_results?.result?.entity_set?.urls ?? []),
    ...(tweet.legacy.entities?.urls ?? [])];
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
    image: (fields.photo_image_full_size_original ?? fields.thumbnail_image_original ?? fields.thumbnail_image)?.image_value?.url,
  };
}

function post(tweet: Raw, attachments: Attachment[]): Post {
  const user = author(tweet);
  const l = tweet.legacy;
  if (!tweet.rest_id) throw new Error("X tweet is missing its ID");
  const url = `https://x.com/${user.handle}/status/${tweet.rest_id}`;
  const media: Media[] = [];
  for (const m of l.extended_entities?.media ?? l.entities?.media ?? []) {
    const photo = m.type === "photo";
    const info = m.video_info;
    const mp4 = info?.variants?.filter((v: Raw) => v.content_type === "video/mp4")
      .sort((a: Raw, b: Raw) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
    const src = URL.parse((photo ? m.media_url_https : mp4?.url ?? url) ?? "");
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
      width,
      height,
      alt,
      poster,
      duration: durationMs != null ? durationMs / 1000 : undefined,
    });
  }
  return {
    id: tweet.rest_id,
    url,
    author: user,
    createdAt: new Date(l.created_at).toISOString(),
    ...richText(tweet),
    media,
    language: l.lang,
    replyingTo: l.in_reply_to_screen_name ?? undefined,
    card: linkCard(tweet),
    poll: pollData(tweet),
    counts: {
      replies: l.reply_count,
      reposts: l.retweet_count,
      likes: l.favorite_count,
      bookmarks: l.bookmark_count,
      views: tweet.views?.count != null ? Number(tweet.views.count) : undefined,
    },
  };
}

function unwrap(result?: Raw): Raw | undefined {
  if (result?.__typename === "TweetWithVisibilityResults") result = result.tweet;
  if (!result || ["TweetTombstone", "TweetUnavailable"].includes(result.__typename)) return;
  if (!result.legacy) throw new Error("Unexpected X tweet result: " + result.__typename);
  return result;
}

// X's API text escapes these three, and its entity offsets count the escaped form.
const unescape = (s: string) => s.replace(/&(amp|lt|gt);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">" })[c]!);
const byline = (a: Author) => `${a.name} (@${a.handle})`;
const attributed = (p: Post) => `\n\n${byline(p.author)}: ${unescape(p.text)}`;
const authorId = (t: Raw) => t.legacy.user_id_str ?? t.core?.user_results?.result?.rest_id;
const selfReply = (t: Raw) => !!t.legacy.in_reply_to_user_id_str && t.legacy.in_reply_to_user_id_str === authorId(t);

function withQuote(tweet: Raw, attachments: Attachment[], log: (message: string) => void) {
  const result = post(tweet, attachments);
  const quote = unwrap(tweet.quoted_status_result?.result);
  if (quote) result.quoted = post(quote, attachments);
  else if (tweet.legacy.is_quote_status) log("Skipped unavailable quoted post");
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
  const repost = wrapper.legacy.retweeted_status_result;
  const tweet = repost ? unwrap(repost.result) : wrapper;
  if (!tweet) return;
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...body } = withQuote(tweet, attachments, log);
  const inThread = !!tweet.legacy.self_thread?.id_str || selfReply(tweet);
  const meta: Meta = { ...body, inThread: inThread || undefined, repostedBy: repost ? author(wrapper) : undefined };
  const saved: Item<Meta> = {
    externalId: id,
    url,
    createdAt,
    author: byline(body.author),
    creator: toViewAuthor(body.author),
    attachments,
    meta,
    text: unescape(body.text) + (body.quoted ? attributed(body.quoted) : ""),
  };
  if (source === "sync") {
    const truncated = (tweet.legacy.truncated || tweet.note_tweet) && !tweet.note_tweet?.note_tweet_results?.result?.text;
    if (inThread || tweet.legacy.in_reply_to_status_id_str || body.replyingTo || truncated) saved.partial = true;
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

async function openDetail(page: Page, url: string, id: string) {
  const operations = new Set<string>();
  const seen = () => "GraphQL operations seen: " + ([...operations].join(", ") || "none");
  async function checkSession() {
    if (/^\/(i\/flow\/login|login|account\/access)(\/|$)/.test(new URL(page.url()).pathname)
      || await page.locator('script[src*="/entry-client-logged-out-"]').count()
      || await page.getByTestId("loginButton").isVisible())
      throw new NeedsAuth("X requires sign-in. " + seen());
  }
  try {
    const [response] = await Promise.all([
      page.waitForResponse(r => {
        const api = new URL(r.url());
        const operation = api.pathname.match(/\/graphql\/[^/]+\/(\w+)$/)?.[1];
        if (operation) operations.add(operation);
        return api.origin === "https://x.com" && operation === "TweetDetail"
          && JSON.parse(api.searchParams.get("variables") ?? "{}").focalTweetId === id;
      }),
      page.goto(url, { waitUntil: "domcontentloaded" }).then(checkSession),
    ]);
    return response;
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
  const cursors = new Map<string, string>();
  const instructions = json.data?.threaded_conversation_with_injections_v2?.instructions;
  if (!Array.isArray(instructions)) {
    if (errors.some(e => [144, 179].includes(e.code))) return { unavailable: true, cursors };
    throw new Error(`X TweetDetail expected conversation instructions, got data keys [${Object.keys(json.data ?? {})}] and error codes [${errors.map(e => e.code)}]`);
  }
  let unavailable = false;
  let replyCursor: string | undefined;
  function group(items: Raw[], conversation: boolean) {
    let previous: string | undefined;
    for (const entry of items) {
      const node = entry.item?.itemContent ?? entry.content?.itemContent;
      if (entry.entryId === "tweet-" + id && node?.itemType === "TimelineTombstone") unavailable = true;
      if (node?.cursorType && previous && node.value) cursors.set(previous, node.value);
      if (conversation && previous === id && ["ShowMore", "ShowMoreThreads"].includes(node?.cursorType))
        replyCursor ??= node.value;
      if (!node || node.promotedMetadata || node.itemType !== "TimelineTweet") continue;
      if (!node.tweet_results) throw new Error("X TweetDetail expected tweet_results, got " + Object.keys(node));
      const tweet = unwrap(node.tweet_results.result);
      if (tweet) {
        if (!tweets.has(tweet.rest_id)) tweets.set(tweet.rest_id, tweet);
        if (conversation) replyTweets?.set(tweet.rest_id, tweet);
      } else if (entry.entryId === "tweet-" + id) unavailable = true;
      previous = tweet?.rest_id;
    }
  }
  for (const instruction of instructions) {
    for (const entry of instruction.entries ?? []) {
      const content = entry.content;
      const cursor = content?.itemContent ?? content;
      if (["Bottom", "ShowMore", "ShowMoreThreads"].includes(cursor?.cursorType) && cursor.value)
        replyCursor ??= cursor.value;
      group(content?.items ?? [entry], /^(tweet|conversationthread)-/.test(entry.entryId));
      const entryId = /^tweet-(\d+)$/.exec(entry.entryId)?.[1];
      const ancestor = entryId && tweets.get(entryId);
      if (ancestor && !tweets.has(id)) ancestors?.push(ancestor);
    }
    if (instruction.moduleItems) group(instruction.moduleItems, !instruction.moduleEntryId || instruction.moduleEntryId.startsWith("conversationthread-"));
  }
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
  if (!owner) throw new Error("X TweetDetail expected author ID, got none");
  const own = [...tweets.values()].filter(t => authorId(t) === owner);
  const posts = [focal];
  let parent: Raw | undefined;
  while ((parent = own.find(t => t.rest_id === posts[0]!.legacy.in_reply_to_status_id_str)) && !posts.includes(parent)) posts.unshift(parent);
  let child: Raw | undefined;
  while ((child = own.find(t => t.legacy.in_reply_to_status_id_str === posts.at(-1)!.rest_id)) && !posts.includes(child)) posts.push(child);
  return posts;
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
      playAttachment: saved ? undefined : view === "detail" && a ? m.attachment : "",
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

function contentBlocks(p: Part, b: Bookmark<Meta>, view: ViewMode): Block[] {
  // Some cards only know their t.co link; X builds the card from the post's last link.
  const last = p.entities.findLast((e) => e.kind === "link" && !MEDIA_LINK.test(e.url))?.url;
  const card = p.card && { ...p.card, url: p.card.url?.startsWith("https://t.co/") ? (last ?? p.card.url) : p.card.url };
  const runs = textRuns(p, card?.url, p.quoted?.id);
  return blocks(
    runs && { kind: "text", content: runs, lang: p.language },
    mediaBlock(p, b, view),
    !p.media.length && card && linkCardBlock(card, view),
    p.poll && { kind: "poll", options: p.poll.options, footer: p.poll.footer },
    p.quoted && {
      kind: "quote",
      view: {
        blocks: blocks(headerBlock(p.quoted, view, true), ...contentBlocks(p.quoted, b, view)),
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

export default definePlugin<Meta>({
  id: "x",
  name: "X",
  loginUrl: "https://x.com/home",
  full: ["Whole threads", "The post being replied to", "Quoted posts", "Full text of long posts"],
  // The page's bootstrap state names the signed-in user; read from the script text, as page globals may be isolated.
  async whoami({ page }) {
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
    checkLogin(page);
    const script = await page.evaluate(() => Array.from(document.scripts, s => s.textContent ?? "").find(s => s.includes("window.__INITIAL_STATE__=")));
    const state = JSON.parse(script?.match(/window\.__INITIAL_STATE__=(\{.*?\});window\.__META_DATA__/s)?.[1] ?? "{}");
    const user = state.entities?.users?.entities?.[state.session?.user_id];
    return user?.name && { name: user.name, handle: "@" + user.screen_name, avatar: user.profile_image_url_https };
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
    const saved = item(focal, log, "fetch");
    if (!saved) return;
    const replyCursor = detail.replyCursor;
    let posts = chain(focal, tweets);
    const mixed = ancestors.some(t => authorId(t) !== authorId(focal)) || (focal.legacy.in_reply_to_user_id_str && !selfReply(focal));
    const visited = new Set([link.externalId]);
    const usedCursors = new Set<string>();
    const pause = () => page.waitForTimeout(1200 + Math.random() * 800);
    for (let reads = 1; ; reads++) {
      const first = posts[0]!;
      const missingParent = !mixed && selfReply(first) && first.legacy.in_reply_to_status_id_str;
      const tip = posts.at(-1)!;
      const cursor = detail.cursors.get(tip.rest_id);
      const next = missingParent && !visited.has(missingParent) ? missingParent : undefined;
      if ((!cursor || usedCursors.has(cursor)) && !next) break;
      if (posts.length >= 50 || reads >= 12) {
        log(`X thread stopped at ${posts.length} discovered posts after ${reads} detail reads`);
        break;
      }
      await pause();
      if (cursor && !usedCursors.has(cursor)) {
        usedCursors.add(cursor);
        detail = await readCursor(page, response, cursor, link.externalId, tweets, replyTweets);
      } else {
        visited.add(next);
        response = await openDetail(page, "https://x.com/i/status/" + next, next);
        detail = await readDetail(response, next, tweets);
      }
      posts = chain(focal, tweets);
    }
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
    const more = replyCursor && !usedCursors.has(replyCursor);
    if (opts.replies && more) {
      await pause();
      await readCursor(page, initial, replyCursor, link.externalId, new Map(), replyTweets);
    }
    meta.moreReplies = !!more && !opts.replies;
    const threadIds = new Set([focal.rest_id, ...posts.map(t => t.rest_id), ...ancestors.map(t => t.rest_id)]);
    const children = Map.groupBy(
      [...replyTweets.values()].filter(t => !threadIds.has(t.rest_id)),
      t => t.legacy.in_reply_to_status_id_str,
    );
    const saveReply = (t: Raw): Post => {
      const reply = withQuote(t, saved.attachments!, log);
      const nested = children.get(t.rest_id);
      if (nested) reply.replies = nested.map(saveReply);
      return reply;
    };
    meta.replies = [...threadIds].flatMap(id => children.get(id) ?? []).map(saveReply);
    return saved;
  },
  feeds: () => [
    { id: "bookmarks", name: "Bookmarks", icon: "bookmark" },
    { id: "likes", name: "Likes", icon: "heart" },
    { id: "reposts", name: "Reposts", icon: "repost" },
  ],
  async *sync({ page, log }, feed) {
    const reposts = feed.id === "reposts";
    const operation = reposts ? "UserRepostsTimeline" : feed.name;
    let owner: string | undefined;
    let path = "/i/bookmarks";
    if (feed.id !== "bookmarks") {
      const profile = page.getByTestId("AppTabBar_Profile_Link");
      if (!await profile.count()) await page.goto("https://x.com/home");
      const href = await profile.getAttribute("href").catch(() => { checkLogin(page); throw new Error("X profile link missing"); });
      if (!href || !/^\/[\w]+$/.test(href)) throw new Error("Invalid X profile link");
      owner = href.slice(1).toLowerCase();
      path = href + "/" + feed.id;
    }
    const queue: Response[] = [];
    const collect = (r: Response) => {
      const url = new URL(r.url());
      if (url.hostname === "x.com" && url.pathname.includes("/graphql/") && url.pathname.endsWith("/" + operation)) queue.push(r);
    };
    page.on("response", collect);
    const seen = new Set<string>();
    const cursors = new Set<string>();
    try {
      await page.goto("https://x.com" + path, { waitUntil: "domcontentloaded" });
      for (let n = 1; ; n++) {
        const deadline = Date.now() + 30000;
        while (!queue.length) {
          checkLogin(page);
          if (Date.now() > deadline) throw new Error(`X ${feed.name}: no timeline response for page ${n}`);
          if (n > 1) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await page.waitForTimeout(400);
        }
        const response = queue.shift()!;
        const status = response.status();
        if (status === 401 || status === 403) throw new NeedsAuth("X requires sign-in");
        if (!response.ok()) throw new Error(`X ${feed.name}: HTTP ${status}, stopped paging`);
        const json = await response.json();
        const errors: Raw[] = json.errors ?? [];
        if (errors.some(e => [32, 89, 215].includes(e.code))) throw new NeedsAuth("X session expired");
        if (errors.some(e => e.code === 88)) throw new Error("X rate limit reached, stopped paging");
        const timeline = owner ? json.data?.user?.result?.timeline?.timeline : json.data?.bookmark_timeline_v2?.timeline;
        if (!Array.isArray(timeline?.instructions))
          throw new Error(`X ${operation}: expected timeline instructions, got ${typeof timeline?.instructions} (data keys: ${Object.keys(json.data ?? {})})`);
        let bottom: string | undefined, recognized = false, entries = 0;
        for (const instruction of timeline.instructions) {
          if (instruction.type === "TimelineTerminateTimeline") recognized = true;
          if (!Array.isArray(instruction.entries)) continue;
          recognized = true;
          for (const entry of instruction.entries) {
            const c = entry.content;
            if (c.cursorType === "Bottom") bottom = c.value;
            if (c.cursorType) continue;
            entries++;
            const node = c.itemContent;
            if (!node || node.promotedMetadata || node.itemType !== "TimelineTweet") {
              log("Skipped X timeline entry: " + (node?.itemType ?? c.entryType));
              continue;
            }
            if (reposts && !node.tweet_results)
              throw new Error(`X ${operation}: expected tweet_results, got fields ${Object.keys(node)}`);
            const wrapper = unwrap(node.tweet_results?.result);
            if (reposts && wrapper) {
              const repost = wrapper.legacy.retweeted_status_result;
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
        const headers = response.headers();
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
          blocks: blocks(headerBlock(q, "card", false), ...contentBlocks(q, b, view)),
        })),
        ...(threadPosts
          ? threadPosts.map((t, i) => ({
              blocks: blocks(
                i === 0 && headerBlock(t, view, false),
                ...contentBlocks(t, b, view),
                ...(t === p ? ownFooter : []),
              ),
            }))
          : [{ blocks: blocks(headerBlock(p, view, false), ...contentBlocks(p, b, view), ...ownFooter) }]),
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
        headerBlock(p, view, false, threadCue),
        ...contentBlocks(p, b, view),
        ...ownFooter,
        repliesBlock,
        moreRepliesBlock,
      ),
    };
  },
});
