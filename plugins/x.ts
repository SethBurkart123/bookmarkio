import type { Page, Response } from "playwright-core";
import { html, mediaSrc, NeedsAuth, type Attachment, type Item, type Plugin } from "../src/contracts";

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
  id: string; url: string; author: Author; text: string; createdAt: string;
  counts: { replies?: number; reposts?: number; likes?: number; bookmarks?: number; views?: number };
  media: Media[]; entities: Entity[]; language?: string; replyingTo?: string;
  card?: { title?: string; description?: string; image?: string; url?: string };
};
type Meta = Omit<Post, "id" | "url" | "createdAt"> & {
  // text is the main post alone. Entity offsets are UTF-16 indices into each post's own text.
  quoted?: Post;
  repostedBy?: Author;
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

function item(result: Raw | undefined, log: (message: string) => void): Item | undefined {
  const wrapper = unwrap(result);
  if (!wrapper) return;
  const repost = wrapper.legacy.retweeted_status_result;
  const tweet = repost ? unwrap(repost.result) : wrapper;
  if (!tweet) return;
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...body } = post(tweet, attachments);
  const quote = unwrap(tweet.quoted_status_result?.result);
  if (tweet.legacy.is_quote_status && !quote) log("Skipped unavailable quoted post");
  const quoted = quote && post(quote, attachments);
  const meta: Meta = { ...body, quoted, repostedBy: repost ? author(wrapper) : undefined };
  const byline = (a: Author) => `${a.name} (@${a.handle})`;
  return { externalId: id, url, createdAt, author: byline(body.author), attachments, meta,
    text: quoted ? `${body.text}\n\n${byline(quoted.author)}: ${quoted.text}` : body.text };
}

function checkLogin(page: Page) {
  if (/^\/(i\/flow\/login|login|account\/access)(\/|$)/.test(new URL(page.url()).pathname))
    throw new NeedsAuth("Sign in to X to read saved posts");
}

const attachment = (a: Attachment) =>
  a.type === "image" ? html`<img src="${mediaSrc(a)}" alt="" />`
  : a.type === "video" ? html`<video controls src="${mediaSrc(a)}"></video>`
  : html`<a href="${mediaSrc(a)}">${a.url}</a>`;

export default {
  id: "x",
  name: "X",
  loginUrl: "https://x.com/home",
  feeds: () => [
    { id: "bookmarks", name: "Bookmarks" },
    { id: "likes", name: "Likes" },
  ],
  async *sync({ page, log }, feed) {
    const likes = feed.id === "likes";
    let path = "/i/bookmarks";
    if (likes) {
      const profile = page.getByTestId("AppTabBar_Profile_Link");
      if (!await profile.count()) await page.goto("https://x.com/home");
      const href = await profile.getAttribute("href").catch(() => { checkLogin(page); throw new Error("X profile link missing"); });
      if (!href || !/^\/[\w]+$/.test(href)) throw new Error("Invalid X profile link");
      path = href + "/likes";
    }
    const queue: Response[] = [];
    const collect = (r: Response) => {
      const url = new URL(r.url());
      if (url.hostname === "x.com" && url.pathname.includes("/graphql/") && url.pathname.endsWith("/" + feed.name)) queue.push(r);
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
        const timeline = likes ? json.data?.user?.result?.timeline?.timeline : json.data?.bookmark_timeline_v2?.timeline;
        if (!Array.isArray(timeline?.instructions)) throw new Error("Missing X " + feed.name + " instructions");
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
            const saved = item(node.tweet_results?.result, log);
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
  render(b, view) {
    const attachments = view === "card" ? b.attachments.filter((a) => a.type === "image").slice(0, 1) : b.attachments;
    return html`
      ${b.title && html`<h3>${b.title}</h3>`}
      ${view === "detail" && b.author && html`<p>${b.author}</p>`}
      <p>${b.text}</p>
      ${attachments.map(attachment)}`;
  },
} satisfies Plugin;
