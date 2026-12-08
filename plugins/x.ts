import type { Page, Response } from "playwright-core";
import { html, mediaSrc, NeedsAuth, type Attachment, type Bookmark, type Html, type Item, type Plugin } from "../src/contracts";

// X varies optional fields by tweet type and by web client version.
type Raw = Record<string, any>;
type Author = { name: string; handle: string; avatar?: string; verified: boolean };
type Entity = { start: number; end: number; kind: "link" | "mention" | "hashtag" | "symbol"; url: string };
type Media = {
  attachment: number; // Index in Item.attachments, also for quoted media.
  type: "photo" | "video" | "animated_gif";
  poster?: string; width?: number; height?: number; aspect?: [number, number]; durationMs?: number; alt?: string;
};
type Post = {
  replies?: Post[]; // First visible answer to this reply, at most one level deep.
  quoted?: Post; // One level of quoting, with media indexed into the same attachments.
  id: string; url: string; author: Author; text: string; createdAt: string;
  counts: { replies?: number; reposts?: number; likes?: number; bookmarks?: number; views?: number };
  media: Media[]; entities: Entity[]; language?: string; replyingTo?: string;
  card?: { title?: string; description?: string; image?: string; url?: string };
};
type Meta = Omit<Post, "id" | "url" | "createdAt" | "replies"> & {
  // text is the main post alone. Entity offsets are UTF-16 indices into each post's own text.
  parents?: Post[]; // Visible ancestors in a mixed-author conversation, root to direct parent.
  replies?: Post[]; // Up to 20 direct replies from other authors in X's displayed order, when requested.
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
  return { name, handle, avatar: user.avatar?.image_url ?? user.legacy?.profile_image_url_https,
    verified: !!(user.is_blue_verified || user.verification?.verified || user.legacy?.verified) };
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

function linkCard(tweet: Raw): Post["card"] {
  const card = tweet.card?.legacy;
  if (!card) return;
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
    return { title: details?.title?.content, description: details?.subtitle?.content,
      image: unified.media_entities?.[media?.id]?.media_url_https,
      url: unified.destination_objects?.[details?.destination ?? media?.destination]?.data?.url_data?.url ?? url };
  }
  return { title: fields.title?.string_value, description: fields.description?.string_value, url,
    image: (fields.photo_image_full_size_original ?? fields.thumbnail_image_original ?? fields.thumbnail_image)?.image_value?.url };
}

function post(tweet: Raw, attachments: Attachment[]): Post {
  const user = author(tweet);
  const l = tweet.legacy;
  const media: Media[] = [];
  for (const m of l.extended_entities?.media ?? l.entities?.media ?? []) {
    const photo = m.type === "photo";
    const info = m.video_info;
    const mp4 = info?.variants?.filter((v: Raw) => v.content_type === "video/mp4")
      .sort((a: Raw, b: Raw) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
    if (!photo && !mp4) throw new Error("X video has no direct MP4");
    const url = photo ? new URL(m.media_url_https) : new URL(mp4.url);
    if (photo) url.searchParams.set("name", "orig");
    media.push({ attachment: attachments.length, type: m.type, poster: photo ? undefined : m.media_url_https,
      width: m.original_info?.width, height: m.original_info?.height, aspect: info?.aspect_ratio,
      durationMs: info?.duration_millis, alt: m.ext_alt_text });
    attachments.push({ type: photo ? "image" : "video", url: url.href });
  }
  if (!tweet.rest_id) throw new Error("X tweet is missing its ID");
  return { id: tweet.rest_id, url: `https://x.com/${user.handle}/status/${tweet.rest_id}`, author: user,
    createdAt: new Date(l.created_at).toISOString(), ...richText(tweet), media, language: l.lang,
    replyingTo: l.in_reply_to_screen_name ?? undefined, card: linkCard(tweet),
    counts: { replies: l.reply_count, reposts: l.retweet_count, likes: l.favorite_count,
      bookmarks: l.bookmark_count, views: tweet.views?.count != null ? Number(tweet.views.count) : undefined } };
}

function unwrap(result?: Raw): Raw | undefined {
  if (result?.__typename === "TweetWithVisibilityResults") result = result.tweet;
  if (!result || ["TweetTombstone", "TweetUnavailable"].includes(result.__typename)) return;
  if (!result.legacy) throw new Error("Unexpected X tweet result: " + result.__typename);
  return result;
}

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

function item(wrapper: Raw | undefined, log: (message: string) => void, source: "sync" | "fetch"): Item | undefined {
  if (!wrapper) return;
  const repost = wrapper.legacy.retweeted_status_result;
  const tweet = repost ? unwrap(repost.result) : wrapper;
  if (!tweet) return;
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...body } = withQuote(tweet, attachments, log);
  const inThread = !!tweet.legacy.self_thread?.id_str || selfReply(tweet);
  const meta: Meta = { ...body, inThread: inThread || undefined, repostedBy: repost ? author(wrapper) : undefined };
  const saved: Item = { externalId: id, url, createdAt, author: byline(body.author), attachments, meta,
    text: unescape(body.text) + (body.quoted ? attributed(body.quoted) : "") };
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

type View = "card" | "detail";
type Part = Post & { quoted?: Post }; // parents and thread parts may quote a post
const MEDIA_LINK = /\/status\/\d+\/(photo|video)\/\d+$/;
const ICONS = {
  replies: ["M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"],
  reposts: ["m2 9 3-3 3 3", "M13 18H7a2 2 0 0 1-2-2V6", "m22 15-3 3-3-3", "M11 6h6a2 2 0 0 1 2 2v10"],
  likes: ["M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"],
  bookmarks: ["M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"],
  views: ["M5 21v-6", "M12 21V3", "M19 21V9"],
  verified: ["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z", "m16 9-5.5 5.5L8 12"],
  thread: ["M12 3v6", "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0", "M12 15v6"],
  reply: ["M20 18v-2a4 4 0 0 0-4-4H4", "m9 17-5-5 5-5"],
  play: ["M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"],
};
const METRICS = [["replies", "Replies"], ["reposts", "Reposts"], ["likes", "Likes"], ["bookmarks", "Bookmarks"], ["views", "Views"]] as const;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** "5m", "3h", "Mar 3", "Mar 3, 2024", as X's timeline shows it. */
function ago(iso: string) {
  const date = new Date(iso);
  const s = (Date.now() - date.getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return (date.getFullYear() === new Date().getFullYear() ? monthDay : day).format(date);
}

const duration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
// X's API text escapes these three, and its entity offsets count the escaped form.
const unescape = (s: string) => s.replace(/&(amp|lt|gt);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">" })[c]!);
const web = (url?: string) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const shortUrl = (url: string) => {
  const chars = [...url.replace(/^https?:\/\/(www\.)?/i, "")];
  return chars.length > 32 ? chars.slice(0, 31).join("") + "…" : chars.join("");
};

/** The text with its entities linked, minus what X itself hides: a reply's leading @mentions, and media, quote and card links at the end. */
function text(p: Post, card?: string, quoted?: string) {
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
  const parts: (string | Html)[] = [];
  let at = start;
  for (const e of p.entities) {
    if (e.start < at || e.end > end) continue;
    const label = unescape(p.text.slice(e.start, e.end));
    const href = web(e.url);
    parts.push(unescape(p.text.slice(at, e.start)), href ? html`<a href="${href}">${e.kind === "link" ? shortUrl(label) : label}</a>` : label);
    at = e.end;
  }
  parts.push(unescape(p.text.slice(at, end)));
  return html`<p class="text" dir="auto" lang="${p.language}">${parts}</p>`;
}

const avatar = (a: Author) =>
  a.avatar ? html`<img class="avatar" src="${a.avatar.replace("_normal.", "_bigger.")}" alt="" width="36" height="36" loading="lazy" />` : html`<span class="avatar"></span>`;

/** `thread` is the card's cue: the part count when known, else true. */
function header(p: Post, view: View, quoted: boolean, thread?: number | boolean) {
  // The opened post shows its full date under the text instead; a quoted post's time links to it.
  const time = p.createdAt && (quoted || view === "card") && html`<time datetime="${p.createdAt}">${ago(p.createdAt)}</time>`;
  return html`<header class="x-head">${avatar(p.author)}<span class="x-who">
    <span class="x-name"><b>${p.author.name}</b>${p.author.verified && icon("verified", "Verified")}</span>
    <span class="meta">@${p.author.handle}</span>
    ${thread && html`<span class="meta x-cue">${icon("thread", "Thread")}${typeof thread === "number" && thread}</span>`}
    ${time && (quoted ? html`<a class="meta x-time" href="${p.url}">${time}</a>` : html`<span class="meta x-time">${time}</span>`)}
  </span></header>`;
}

/** X's grid: one item at its own shape, 2 to 4 in a 16:9 box; more show "+N" in cards and a square grid in detail. */
function media(p: Post, b: Bookmark, view: View) {
  if (!p.media.length) return;
  const shown = view === "card" ? p.media.slice(0, 4) : p.media;
  const more = p.media.length - shown.length;
  const cell = (m: Media, i: number) => {
    const a = b.attachments[m.attachment];
    const [width, height] = m.width && m.height ? [m.width, m.height] : [16, 9];
    const gif = m.type === "animated_gif";
    if (view === "detail" && a && (m.type === "photo" || a.path))
      return m.type === "photo"
        ? html`<a class="x-m" href="${a.url}"><img src="${mediaSrc(a)}" alt="${m.alt ?? ""}" width="${width}" height="${height}" loading="lazy" /></a>`
        : html`<div class="x-m"><video src="${mediaSrc(a)}" poster="${m.poster}" width="${width}" height="${height}" controls preload="none" ${gif && html`loop muted`}></video></div>`;
    const src = m.type === "photo" ? a && mediaSrc(a) : m.poster;
    // An unsaved video is its poster: the app saves and plays it on click in the opened post (see Plugin.render).
    return html`<div class="x-m" ${m.type !== "photo" && html`data-play="${view === "detail" && a ? m.attachment : ""}"`}>
      ${src && html`<img src="${src}" alt="${m.alt ?? ""}" width="${width}" height="${height}" loading="lazy" />`}
      ${m.type === "video" && html`<span class="x-play">${icon("play", "Video")}</span>`}
      ${(gif || m.durationMs) && html`<span class="x-badge">${gif ? "GIF" : duration(m.durationMs!)}</span>`}
      ${more > 0 && i === 3 && html`<span class="x-more">+${more}</span>`}
    </div>`;
  };
  return html`<div class="media ${shown.length > 4 ? "x-many" : `x-n${shown.length}`}">${shown.map(cell)}</div>`;
}

function preview(card: NonNullable<Post["card"]>, view: View) {
  const href = web(card.url);
  if (!href || !(card.title || card.image)) return;
  return html`<a class="x-card" href="${href}">
    ${card.image && html`<img src="${card.image}" alt="" width="1200" height="628" loading="lazy" />`}
    <span class="x-card-text">
      <span class="meta">${href.replace(/^https?:\/\/(www\.)?([^/?#]+).*$/i, "$2")}</span>
      ${card.title && html`<span>${card.title}</span>`}
      ${view === "detail" && card.description && html`<span class="meta">${card.description}</span>`}
    </span>
  </a>`;
}

/** A post's text, media or link card, and quoted post. */
function content(p: Part, b: Bookmark, view: View) {
  // Some cards only know their t.co link; X builds the card from the post's last link.
  const last = p.entities.findLast((e) => e.kind === "link" && !MEDIA_LINK.test(e.url))?.url;
  const card = p.card && { ...p.card, url: p.card.url?.startsWith("https://t.co/") ? (last ?? p.card.url) : p.card.url };
  return html`${text(p, card?.url, p.quoted?.id)}${media(p, b, view)}${!p.media.length && card && preview(card, view)}
    ${p.quoted && html`<div class="quote">${header(p.quoted, view, true)}${text(p.quoted)}${media(p.quoted, b, view)}</div>`}`;
}

// Zero shows as the bare icon, as on X. Reposts, Likes and Bookmarks are also feed names: lit when the owner's post is in that feed.
const metrics = (p: Post, collections: string[]) => html`<footer class="metrics">${METRICS.map(([key, label]) => {
  const n = p.counts[key];
  return n != null && html`<span class="${collections.includes(label) && `x-on x-${key}`}" title="${full.format(n)} ${label}">${icon(key, label)}<b>${n ? compact.format(n) : ""}</b></span>`;
})}</footer>`;

/** A button the app runs (Plugin.render's data-action): re-reads the post, with replies for "replies". */
const action = (name: "refresh" | "replies", glyph: keyof typeof ICONS, label: string) =>
  html`<div class="x-action"><button type="button" data-action="${name}">${icon(glyph)}${label}</button></div>`;

/** Someone else's reply under the opened post, compact as in a thread; nested is its one answer, indented. */
const reply = (r: Post, b: Bookmark, nested = false) =>
  html`<article class="x-reply ${nested && "x-nested"}">${header(r, "card", false)}<div class="x-body">${content(r, b, "card")}${metrics(r, [])}</div></article>`;

export default {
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
  fromUrl(url) {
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
    const replyTweets = opts.replies ? new Map<string, Raw>() : undefined;
    let detail = await readDetail(response, link.externalId, tweets, ancestors, replyTweets);
    const focal = tweets.get(link.externalId);
    if (!focal) {
      if (detail.unavailable) return;
      throw new Error(`X TweetDetail expected focal post or tombstone, got ${tweets.size} other posts`);
    }
    const saved = item(focal, log, "fetch");
    if (!saved) return;
    const isDirectReply = (t: Raw) => t.legacy.in_reply_to_status_id_str === focal.rest_id && authorId(t) !== authorId(focal);
    const replyCursor = replyTweets && detail.replyCursor && [...replyTweets.values()].filter(isDirectReply).length < 10
      ? detail.replyCursor : undefined;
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
        detail = await readCursor(page, response, cursor, link.externalId, tweets, cursor === replyCursor ? replyTweets : undefined);
      } else {
        visited.add(next);
        response = await openDetail(page, "https://x.com/i/status/" + next, next);
        detail = await readDetail(response, next, tweets);
      }
      posts = chain(focal, tweets);
    }
    if (mixed) posts = posts.slice(posts.indexOf(focal));
    if (posts.length > 50) {
      log(`X thread limited to 50 of ${posts.length} discovered posts`);
      const start = Math.max(0, posts.indexOf(focal) - 49);
      posts = posts.slice(start, start + 50);
    }
    const meta = saved.meta as Meta;
    meta.threadIndex = posts.findIndex(t => t.rest_id === focal.rest_id);
    const related = (t: Raw) => {
      const p = withQuote(t, saved.attachments!, log);
      saved.text += attributed(p) + (p.quoted ? attributed(p.quoted) : "");
      return p;
    };
    meta.thread = posts.filter(t => t.rest_id !== focal.rest_id).map(related);
    if (mixed) meta.parents = ancestors.map(related);
    if (meta.thread.length) meta.inThread = true;
    if (replyTweets) {
      if (replyCursor && !usedCursors.has(replyCursor)) {
        await pause();
        await readCursor(page, initial, replyCursor, link.externalId, new Map(), replyTweets);
      }
      const candidates = [...replyTweets.values()];
      meta.replies = candidates.filter(isDirectReply).slice(0, 20).map(t => {
        const reply = withQuote(t, saved.attachments!, log);
        const child = candidates.find(c => c.legacy.in_reply_to_status_id_str === t.rest_id);
        if (child) reply.replies = [withQuote(child, saved.attachments!, log)];
        return reply;
      });
    }
    return saved;
  },
  feeds: () => [
    { id: "bookmarks", name: "Bookmarks" },
    { id: "likes", name: "Likes" },
    { id: "reposts", name: "Reposts" },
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
  // Card: avatar gutter + content column. Detail: header row, then the content at full width.
  css: `
.x-post, .x-parent { display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 12px; }
.x-head { display: contents; }
.x-head > .avatar { grid-column: 1; grid-row: span 2; }
.x-who, .x-body { grid-column: 2; }
.x-context { grid-column: 1 / -1; display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 12px; align-items: center; margin-bottom: 4px; color: var(--muted-foreground); font-size: 13px; font-weight: 500; }
.plugin-body .x-context .icon { justify-self: end; width: 14px; height: 14px; }
.x-who { display: flex; flex: 1; align-items: baseline; gap: 6px; min-width: 0; white-space: nowrap; }
.x-who > * { overflow: hidden; text-overflow: ellipsis; }
.x-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.x-name b { overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.plugin-body .x-name .icon { color: var(--muted-foreground); }
.x-time { color: var(--muted-foreground); flex: none; margin-left: auto; }
.x-who > .x-cue { display: inline-flex; flex: none; align-self: center; align-items: center; gap: 2px; font-variant-numeric: tabular-nums; }
.plugin-body .x-cue .icon { width: 14px; height: 14px; }
.x-body { margin-top: 2px; }
.x-body > * + * { margin-top: 12px; }
.plugin-body[data-view="card"] .x-body > :first-child:not(.text) { margin-top: 10px; }
.x-body > time { display: block; }
.plugin-body .metrics .x-on b { color: inherit; }
.plugin-body .metrics .x-likes { color: var(--tag-red); }
.plugin-body .metrics .x-bookmarks { color: var(--tag-blue); }
.plugin-body .metrics .x-reposts { color: var(--tag-green); }
.plugin-body .metrics .x-likes .icon, .plugin-body .metrics .x-bookmarks .icon { fill: currentColor; }
.plugin-body[data-view="detail"] > .x-post { display: block; }
.plugin-body[data-view="detail"] .x-context { grid-template-columns: 40px minmax(0, 1fr); }
.plugin-body[data-view="detail"] > .x-post > .x-head { display: flex; align-items: center; gap: 12px; }
.plugin-body[data-view="detail"] > .x-post > .x-head .avatar { width: 40px; height: 40px; }
.plugin-body[data-view="detail"] > .x-post > .x-head .x-who { flex-direction: column; align-items: flex-start; gap: 0; }
.plugin-body[data-view="detail"] > .x-post > .x-body { margin-top: 12px; }
/* A conversation: parents above, then the thread's parts; a line down the avatar column joins each to the next. */
.plugin-body .x-parent + * { margin-top: 0; }
.x-parent { position: relative; grid-template-columns: 40px minmax(0, 1fr); padding-bottom: 16px; }
.plugin-body .x-parent > .x-head > .avatar { width: 40px; height: 40px; }
.plugin-body .x-thread { margin-top: 4px; padding: 0; list-style: none; }
.x-thread > li { position: relative; padding-left: 52px; }
.x-thread > li + li { margin-top: 16px; }
.x-thread > li > * + * { margin-top: 12px; }
.x-thread > li > time { display: block; }
.x-parent::before, .x-thread > li:not(:last-child)::before { content: ""; position: absolute; left: 19px; width: 2px; border-radius: 1px; background: color-mix(in srgb, var(--muted-foreground) 35%, transparent); }
.x-parent::before { top: 44px; bottom: 4px; }
.x-thread > li:not(:last-child)::before { top: 0; bottom: -12px; } /* stops 4 px short: each part's start shows */
/* Replies under the opened post: each in the thread's compact layout, its one answer indented and joined by an elbow. */
.plugin-body .x-replies { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border); }
.x-replies > h3 { display: flex; align-items: baseline; gap: 6px; font-size: 15px; }
.plugin-body .x-replies > ol { margin-top: 16px; padding: 0; list-style: none; }
.x-replies li + li { margin-top: 20px; }
.x-reply { position: relative; display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 12px; }
.x-reply:has(+ .x-nested) { padding-bottom: 12px; }
.x-reply:has(+ .x-nested)::before, .x-nested::before { content: ""; position: absolute; border: 0 solid color-mix(in srgb, var(--muted-foreground) 35%, transparent); }
.x-reply:has(+ .x-nested)::before { left: 17px; top: 40px; bottom: 0; border-left-width: 2px; }
.x-nested { margin-left: 48px; }
.x-nested::before { left: -31px; top: 0; width: 29px; height: 19px; border-left-width: 2px; border-bottom-width: 2px; border-bottom-left-radius: 12px; }
.plugin-body .x-reply .metrics b { color: inherit; font-weight: 400; }
.plugin-body .quote { overflow: hidden; }
.plugin-body .quote .x-head { display: flex; align-items: center; gap: 6px; }
.plugin-body .quote .avatar { width: 20px; height: 20px; }
.quote > .text { margin-top: 4px; }
.plugin-body .quote > .media { margin: 12px -12px -12px; border-radius: 0; outline: none; border-top: 1px solid var(--border); }
.x-n2, .x-n3, .x-n4 { aspect-ratio: 16 / 9; grid-template-rows: minmax(0, 1fr); }
.x-n3, .x-n4 { grid-template-rows: repeat(2, minmax(0, 1fr)); }
.x-n3 > :first-child { grid-row: span 2; }
.x-many > * { aspect-ratio: 1; }
.x-m { position: relative; display: block; min-height: 0; background: var(--muted); }
.x-play, .x-badge, .x-more { position: absolute; color: var(--color-white, #fff); background: color-mix(in srgb, var(--color-black, #000) 65%, transparent); }
.x-play { top: 50%; left: 50%; display: grid; place-items: center; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 9999px; }
.plugin-body .x-play .icon { width: 18px; height: 18px; fill: currentColor; stroke: none; }
.x-badge { left: 8px; bottom: 8px; padding: 0 4px; border-radius: 4px; font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.x-more { inset: 0; display: grid; place-items: center; font-size: 22px; }
.plugin-body a.x-card { display: block; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; color: inherit; text-decoration: none; }
.plugin-body a.x-card:hover { background: var(--accent); }
.plugin-body a.x-card img { aspect-ratio: 1200 / 628; border-radius: 0; outline: none; border-bottom: 1px solid var(--border); }
.x-card-text { display: grid; gap: 2px; padding: 12px; font-size: 14px; line-height: 1.4; }
.x-card-text > :nth-child(2) { font-weight: 500; }
`,
  render(b, view) {
    const m = b.meta as Meta & { parents?: Part[]; thread?: Part[] };
    const p: Part = { ...m, id: b.externalId, url: b.url, createdAt: b.createdAt ?? "" };
    const detail = view === "detail";
    // The opened post reads as X shows a conversation: the posts above it, then the author's thread with this post in place.
    const at = Math.min(Math.max(m.threadIndex ?? 0, 0), m.thread?.length ?? 0);
    const thread = detail && m.thread?.length ? [...m.thread.slice(0, at), p, ...m.thread.slice(at)] : undefined;
    const parents = detail ? (m.parents ?? []).filter((q) => !m.thread?.some((t) => t.id === q.id)) : [];
    const replyTo = !parents.length && m.replyingTo !== m.author.handle && m.replyingTo;
    const own = html`${detail && !thread && m.inThread && action("refresh", "thread", "Show thread")}
      ${detail && p.createdAt && html`<time class="meta" datetime="${p.createdAt}">${moment.format(new Date(p.createdAt))}</time>`}${metrics(p, b.collections)}
      ${detail && !m.replies && m.counts.replies !== 0 && action("replies", "replies", "Show replies")}`;
    return html`${parents.map((q) => html`<article class="x-parent">${header(q, "card", false)}<div class="x-body">${content(q, b, view)}</div></article>`)}
    ${detail && replyTo && action("refresh", "reply", "Show conversation")}
    <article class="x-post">
      ${m.repostedBy && html`<p class="x-context">${icon("reposts")}<span>${m.repostedBy.name} reposted</span></p>`}
      ${replyTo && html`<p class="x-context">${icon("reply")}<span>Replying to <a href="https://x.com/${replyTo}">@${replyTo}</a></span></p>`}
      ${header(p, view, false, !detail && (m.thread?.length ? m.thread.length + 1 : m.inThread))}
      ${thread
        ? html`<ol class="x-thread">${thread.map((t) => html`<li>${content(t, b, view)}${t === p && own}</li>`)}</ol>`
        : html`<div class="x-body">${content(p, b, view)}${own}</div>`}
    </article>
    ${detail && m.replies?.length && html`<section class="x-replies">
      <h3>Replies<span class="meta">${compact.format(m.counts.replies ?? m.replies.length)}</span></h3>
      <ol>${m.replies.map((r) => html`<li>${reply(r, b)}${r.replies?.slice(0, 1).map((n) => reply(n, b, true))}</li>`)}</ol>
    </section>`}`;
  },
} satisfies Plugin;
