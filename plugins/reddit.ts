import { z } from "zod";
import { html, Html, mediaSrc, NeedsAuth, type Attachment, type Bookmark, type Item, type Plugin, type SyncContext } from "../src/contracts";
import { articleContent } from "./shared/article";
import { thread as tree, threadCss } from "./shared/thread";

const origin = "https://www.reddit.com";
const loginUrl = origin + "/user/me/saved/";

type Comment = { author?: string; avatarUrl?: string; url: string; markdown: string; bodyHtml?: string; replies: Comment[] };
type Meta = {
  kind: "post" | "comment";
  subreddit: string;
  subredditIcon?: string;
  postType?: "self" | "link" | "image" | "gallery" | "video" | "crosspost" | "poll";
  markdown: string; // Original selftext or comment body.
  bodyHtml?: string;
  score?: number;
  upvoteRatio?: number;
  commentCount?: number;
  replies?: Comment[];
  awardCount?: number;
  flair?: { text: string; background?: string; color?: string };
  nsfw?: boolean;
  spoiler?: boolean;
  locked?: boolean;
  archived?: boolean;
  removed: boolean;
  deleted: boolean;
  link?: { url: string; domain?: string };
  embedUrl?: string;
  media: { url: string; width?: number; height?: number; caption?: string; poster?: string; duration?: number }[];
  parentPost?: { id: string; title: string; permalink: string; subreddit: string; author?: string; markdown?: string };
  poll?: { options: string[]; totalVotes?: number; endsAt?: number }; // endsAt is Unix milliseconds.
};

const str = z.string().nullish();
const num = z.number().nullish();
const flag = z.boolean().nullish();
const source = z.object({ url: str, width: num, height: num });
const video = z.object({ fallback_url: str, width: num, height: num, duration: num });
const embed = z.object({
  reddit_video: video.nullish(),
  oembed: z.object({ url: str, thumbnail_url: str }).nullish(),
});
const record = z.object({
  name: z.string(), permalink: z.string().startsWith("/"), subreddit: z.string(),
  title: str, author: str, author_fullname: str, created_utc: num, body: str, body_html: str, selftext: str, selftext_html: str,
  link_title: str, link_permalink: str, link_id: str, link_author: str, link_flair_text: str,
  link_flair_background_color: str, link_flair_text_color: str, subreddit_icon: str,
  sr_detail: z.object({ community_icon: str, icon_img: str }).nullish(),
  score: num, upvote_ratio: num, num_comments: num, total_awards_received: num,
  over_18: flag, spoiler: flag, locked: flag, archived: flag, removed_by_category: str,
  post_hint: str, is_self: flag, is_video: flag, is_gallery: flag, domain: str,
  url_overridden_by_dest: str, url: str, thumbnail: str, crosspost_parent: str,
  secure_media: embed.nullish(), media: embed.nullish(),
  preview: z.object({ images: z.array(z.object({ source })), reddit_video_preview: video.nullish() }).nullish(),
  gallery_data: z.object({ items: z.array(z.object({ media_id: z.string(), caption: str })) }).nullish(),
  media_metadata: z.record(z.string(), z.object({
    s: z.object({ x: num, y: num, u: str, gif: str, mp4: str }).nullish(),
  })).nullish(),
  poll_data: z.object({
    options: z.array(z.object({ text: z.string() })), total_vote_count: num, voting_end_timestamp: num,
  }).nullish(),
});
const listing = z.object({
  kind: z.literal("Listing"),
  data: z.object({
    after: z.string().nullable(),
    children: z.array(z.object({
      kind: z.enum(["t1", "t3"]), data: record.extend({ crosspost_parent_list: z.array(record).nullish() }),
    })),
  }),
});

const comments = z.object({
  kind: z.literal("Listing"),
  data: z.object({
    get children() {
      return z.array(z.union([
        z.object({ kind: z.literal("more") }),
        z.object({ kind: z.literal("t1"), data: record.extend({
          get replies(): z.ZodOptional<z.ZodUnion<readonly [z.ZodLiteral<"">, typeof comments]>> {
            return z.union([z.literal(""), comments]).optional();
          },
        }) }),
      ]));
    },
  }),
});

function discussion(list: z.infer<typeof comments>, text: string[], authors: Map<string, Comment[]>): Comment[] {
  return list.data.children.flatMap((row) => {
    if (row.kind !== "t1") return [];
    const d = row.data;
    const body = d.body && !/^\[(deleted|removed)\]$/.test(d.body) ? d.body : undefined;
    if (body) text.push(body);
    const replies = d.replies ? discussion(d.replies, text, authors) : [];
    if (!body) return replies;
    const comment: Comment = { author: d.author ?? undefined, url: permalink(d.permalink), markdown: body, bodyHtml: d.body_html ?? undefined, replies };
    if (d.author_fullname && /^t2_[a-z0-9]+$/i.test(d.author_fullname)) {
      const byAuthor = authors.get(d.author_fullname);
      if (byAuthor) byAuthor.push(comment);
      else authors.set(d.author_fullname, [comment]);
    }
    return [comment];
  });
}

function mediaUrl(...urls: (string | null | undefined)[]) {
  return urls.find(url => url && /^https?:\/\//i.test(url))?.replaceAll("&amp;", "&");
}

function permalink(path: string) {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error("Unexpected Reddit permalink origin");
  return url.href;
}

function item({ kind, data: d }: z.infer<typeof listing>["data"]["children"][number]): Item {
  if (!new RegExp("^" + kind + "_[a-z0-9]+$").test(d.name)) throw new Error("Invalid Reddit fullname");
  const comment = kind === "t1";
  const parent = d.crosspost_parent_list?.[0];
  const post = parent ?? d;
  const url = permalink(d.permalink);
  const markdown = (comment ? d.body : d.selftext) ?? "";
  const title = comment ? d.link_title : d.title;
  const media = post.secure_media ?? post.media;
  const preview = post.preview?.images[0]?.source;
  const poster = mediaUrl(preview?.url, post.thumbnail, media?.oembed?.thumbnail_url);
  const hosted = media?.reddit_video ?? (media?.oembed ? undefined : post.preview?.reddit_video_preview);
  const target = post.url_overridden_by_dest ?? post.url;
  const image = post.post_hint === "image" || (!!target && /\.(?:jpe?g|png|gif|webp|avif)(?:[?#]|$)/i.test(target));
  const type = post.is_gallery || post.gallery_data ? "gallery" : hosted || post.is_video || media?.oembed ? "video"
    : post.poll_data ? "poll" : post.is_self ? "self" : image ? "image" : "link";
  const meta: Meta = {
    kind: comment ? "comment" : "post", markdown, bodyHtml: (comment ? d.body_html : d.selftext_html) ?? undefined, subreddit: d.subreddit,
    subredditIcon: mediaUrl(d.sr_detail?.community_icon, d.sr_detail?.icon_img, d.subreddit_icon),
    postType: comment ? undefined : parent || d.crosspost_parent ? "crosspost" : type,
    score: d.score ?? undefined, upvoteRatio: d.upvote_ratio ?? undefined, commentCount: d.num_comments ?? undefined,
    awardCount: d.total_awards_received ?? undefined, flair: d.link_flair_text ? {
      text: d.link_flair_text, background: d.link_flair_background_color || undefined, color: d.link_flair_text_color || undefined,
    } : undefined,
    nsfw: d.over_18 ?? undefined, spoiler: d.spoiler ?? undefined, locked: d.locked ?? undefined, archived: d.archived ?? undefined,
    removed: markdown.trim() === "[removed]" || (!!d.removed_by_category && d.removed_by_category !== "deleted"),
    deleted: markdown.trim() === "[deleted]" || d.removed_by_category === "deleted",
    media: [],
  };
  if (comment) {
    if (!d.link_id || !title) throw new Error("Reddit comment is missing parent post identity");
    meta.parentPost = { id: d.link_id, title, permalink: permalink(d.link_permalink || url.replace(/\/[^/]+\/?$/, "/")),
      subreddit: d.subreddit, author: d.link_author ?? undefined };
  } else if (parent) {
    meta.parentPost = { id: parent.name, title: parent.title ?? "", permalink: permalink(parent.permalink),
      subreddit: parent.subreddit, author: parent.author ?? undefined, markdown: parent.selftext ?? undefined };
  }
  const attachments: Attachment[] = [];
  function attach(type: Attachment["type"], details: Meta["media"][number]) {
    attachments.push({ type, url: details.url });
    meta.media.push(details);
  }
  if (!comment) {
    if (type === "gallery") {
      for (const entry of post.gallery_data?.items ?? []) {
        const src = post.media_metadata?.[entry.media_id]?.s;
        const asset = src?.gif || src?.u || src?.mp4;
        if (src && asset) attach(asset === src.mp4 ? "video" : "image", {
          url: asset, width: src.x ?? undefined, height: src.y ?? undefined, caption: entry.caption ?? undefined,
        });
      }
    } else if (hosted || post.is_video) {
      attach("video", { url: mediaUrl(hosted?.fallback_url) ?? permalink(post.permalink), poster,
        duration: hosted?.duration ?? undefined, width: hosted?.width ?? undefined, height: hosted?.height ?? undefined });
    } else {
      if (media?.oembed) meta.embedUrl = target ?? media.oembed.url ?? undefined;
      const link = meta.embedUrl ?? (type === "link" ? target : undefined);
      if (link) meta.link = { url: link, domain: post.domain ?? undefined };
      const asset = type === "image" ? mediaUrl(target) ?? poster : poster;
      if (asset) attach("image", { url: asset, width: preview?.width ?? undefined, height: preview?.height ?? undefined });
    }
    if (post.poll_data) meta.poll = { options: post.poll_data.options.map(o => o.text),
      totalVotes: post.poll_data.total_vote_count ?? undefined, endsAt: post.poll_data.voting_end_timestamp ?? undefined };
  }
  const text = [markdown, parent?.selftext].filter(Boolean).map(s =>
    Bun.markdown.ansi(s!, { colors: false, columns: 0 }).trim());
  return { externalId: d.name, url, title: title ?? undefined, author: d.author ?? undefined,
    createdAt: d.created_utc == null ? undefined : new Date(d.created_utc * 1000).toISOString(),
    text: [...text, parent?.title, meta.link?.url, meta.link?.domain, ...(meta.poll?.options ?? [])].filter(Boolean).join("\n\n"),
    attachments, meta };
}

async function readJSON(page: SyncContext["page"], url: string, single = false): Promise<unknown> {
  const result = await page.evaluate(async path => {
    const r = await fetch(path);
    const json = r.headers.get("content-type")?.includes("json");
    return { status: r.status, login: new URL(r.url).pathname.startsWith("/login"), data: json ? await r.json() : undefined };
  }, url);
  if (result.status === 429) throw new Error("Reddit rate limited the request (429), stopping");
  if (single && !result.login && (result.status === 404 || result.status === 410 ||
    (result.status === 403 && result.data?.reason === "private"))) return null;
  if (result.login || [401, 403].includes(result.status)) throw new NeedsAuth("Sign in to Reddit to access this resource");
  if (result.status !== 200) throw new Error(`Reddit returned HTTP ${result.status}`);
  if (result.data === undefined) throw new Error("Reddit returned a page instead of the requested JSON");
  return result.data;
}

async function signedInUser(page: SyncContext["page"]) {
  // The profile alias resolves the current username without cookies or OAuth tokens in plugin code.
  const response = await page.goto(loginUrl, { waitUntil: "domcontentloaded" });
  if (response?.status() === 429) throw new Error("Reddit rate limited profile lookup (429)");
  if ([401, 403].includes(response?.status() ?? 0)) throw new NeedsAuth("Reddit denied access to the profile");
  const profile = new URL(page.url());
  if (/^\/(?:login|account\/login|register)(?:\/|$)/.test(profile.pathname)
    || await page.locator('input[type=password]:visible').count()) throw new NeedsAuth("Sign in to Reddit to read saved lists");
  if (!response?.ok() || profile.origin !== origin) throw new Error("Reddit saved profile did not load");
  let user = profile.pathname.match(/^\/user\/([\w-]+)\/saved\/?$/i)?.[1];
  if (!user || user.toLowerCase() === "me") {
    const identity = await readJSON(page, origin + "/api/me.json");
    const me = z.object({ data: z.object({ name: z.string().min(1) }).optional() }).safeParse(identity);
    if (!me.success) throw new Error("Invalid Reddit identity response");
    if (!me.data.data) {
      if (Object.keys(identity as object).length) throw new Error("Missing data in Reddit identity response");
      throw new NeedsAuth("Sign in to Reddit to read saved lists");
    }
    user = me.data.data.name;
  }

  return user;
}

async function* sync({ page, log }: SyncContext, feed: { id: string; name: string }) {
  const user = await signedInUser(page);
  const seen = new Set<string>();
  const cursors = new Set<string>();
  const endpoint = new URL(`/user/${encodeURIComponent(user)}/${feed.id}.json`, origin);
  endpoint.search = "limit=100&raw_json=1&sort=new&sr_detail=1";
  for (let n = 1; ; n++) {
    await page.waitForTimeout(1000 + Math.random() * 1000);
    const parsed = listing.safeParse(await readJSON(page, endpoint.href));
    if (!parsed.success) throw new Error(`Invalid Reddit ${feed.name} listing at ${parsed.error.issues[0]?.path.join(".") || "root"}`);
    const { children, after } = parsed.data.data;
    log(`${feed.name} page ${n}: ${children.length} entries`);
    for (const child of children) {
      if (seen.has(child.data.name)) continue;
      seen.add(child.data.name);
      yield item(child);
    }
    if (after === null) return;
    if (!after || cursors.has(after)) throw new Error("Reddit returned a stalled pagination cursor");
    cursors.add(after);
    endpoint.searchParams.set("after", after);
  }
}

function redditLink(url: URL) {
  if (!/^https?:$/.test(url.protocol)) return;
  const short = url.hostname === "redd.it";
  if (!short && !/^(?:(?:www|old|new|np)\.)?reddit\.com$/.test(url.hostname)) return;
  const path = short ? "/comments" + url.pathname : url.pathname;
  if (short && !/^\/[a-z0-9]+\/?$/i.test(url.pathname)) return;
  const match = /^\/(?:r\/([\w-]+)\/)?comments\/([a-z0-9]+)(?:\/[^/]+(?:\/([a-z0-9]+))?)?\/?$/i.exec(path);
  if (!match) return;
  const [, subreddit, post, comment] = match;
  return { path: path.replace(/\/$/, ""), subreddit, post: post!.toLowerCase(),
    externalId: comment ? "t1_" + comment.toLowerCase() : "t3_" + post!.toLowerCase() };
}

async function fetchItem({ page }: SyncContext, url: URL) {
  const link = redditLink(url);
  if (!link) return;
  await signedInUser(page);
  const json = await readJSON(page, origin + link.path + ".json?raw_json=1&sr_detail=1&context=0&limit=500", true);
  if (json === null) return;
  // context=0 puts the requested comment at the top level. Reddit also returns "more" placeholders.
  const [posts, replies] = z.tuple([listing, comments]).parse(json);
  const post = posts.data.children[0];
  if (!post) return;
  if (post.kind !== "t3" || post.data.name !== "t3_" + link.post) throw new Error("Unexpected Reddit parent post");
  let entry = post;
  let conversation = replies;
  if (link.externalId !== post.data.name) {
    const reply = replies.data.children.find(row => row.kind === "t1" && row.data.name === link.externalId);
    if (reply?.kind !== "t1") return;
    conversation = reply.data.replies || { kind: "Listing", data: { children: [] } };
    entry = { kind: "t1", data: { ...reply.data, link_id: post.data.name, link_title: post.data.title, link_permalink: post.data.permalink,
      link_author: post.data.author, sr_detail: reply.data.sr_detail ?? post.data.sr_detail } };
  }
  const result = item(entry);
  if (result.meta?.deleted || result.meta?.removed) return;
  const text = result.text ? [result.text] : [];
  const authors = new Map<string, Comment[]>();
  const loaded = discussion(conversation, text, authors);
  const ids = [...authors.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    try {
      const profiles = z.record(z.string(), z.object({ profile_img: str })).parse(
        await readJSON(page, origin + "/api/user_data_by_account_ids.json?raw_json=1&ids=" + batch.join(",")));
      for (const id of batch) {
        const avatarUrl = mediaUrl(profiles[id]?.profile_img);
        if (avatarUrl) for (const comment of authors.get(id)!) comment.avatarUrl = avatarUrl;
      }
    } catch { break; } // Profiles are optional, including when Reddit rate-limits the lookup.
  }
  result.text = text.join("\n\n");
  if (result.meta && loaded.length) result.meta.replies = loaded;
  return result;
}

type View = "card" | "detail";
type Media = Meta["media"][number];

const ICONS = {
  score: ["M9 18v-6H5l7-7 7 7h-4v6H9z"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  awards: ["m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526", "M18 8A6 6 0 1 1 6 8a6 6 0 0 1 12 0"],
  saved: ["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"],
  play: ["M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"],
  reply: ["m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"],
  link: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
  hidden: ["M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49", "M14.084 14.158a3 3 0 0 1-4.242-4.242", "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143", "m2 2 20 20"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** "5m", "3h", "Mar 3", "Mar 3, 2024" in the timeline; the full date when opened. */
function when(iso: string, view: View) {
  const date = new Date(iso);
  const s = (Date.now() - date.getTime()) / 1000;
  if (view === "detail" || date.getFullYear() !== new Date().getFullYear()) return day.format(date);
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : monthDay.format(date);
}

const duration = (seconds: number) => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
// Reddit-relative links ("/r/sub") point into reddit.com; anything that is not http(s) stays plain text.
const web = (url: string) => {
  const parsed = URL.parse(url, origin);
  return parsed && /^https?:$/.test(parsed.protocol) ? parsed.href : undefined;
};
const escape = (text: string) => html`${text}`.value;
const tag = (name: string) => (children: string) => `<${name}>${children}</${name}>`;
const link = (children: string, { href }: { href: string }) => {
  const url = web(href);
  return url ? `<a href="${escape(url)}">${children}</a>` : children;
};

/** Reddit markdown as a small, escaped subset; raw HTML blocks are dropped and inline HTML shows as text. */
// Older records can contain Reddit link targets with unescaped spaces.
const redditisms = (source: string) => source.replace(/\]\((https?:\/\/[^\s)]+(?: [^\s)"]+)+)\)/g, (_, url: string) => `](${url.replaceAll(" ", "%20")})`);
const markdown = (source: string) => new Html(Bun.markdown.render(redditisms(source), {
  text: escape, paragraph: tag("p"), heading: (c) => `<p><strong>${c}</strong></p>`, blockquote: tag("blockquote"),
  code: (c) => `<pre><code>${c}</code></pre>`, list: (c, m) => (m.ordered ? `<ol start="${m.start ?? 1}">${c}</ol>` : `<ul>${c}</ul>`),
  listItem: tag("li"), hr: () => "<hr>", strong: tag("strong"), emphasis: tag("em"), strikethrough: tag("del"), codespan: tag("code"),
  link, image: (alt, { src }) => link(alt || escape(src), { href: src }), html: () => "",
  table: (c) => `<div class="reddit-table"><table>${c}</table></div>`, thead: tag("thead"), tbody: tag("tbody"), tr: tag("tr"), th: tag("th"), td: tag("td"),
}, { autolinks: true, permissiveAtxHeaders: true }));

const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;
const named = (author?: string) => (author && author !== "[deleted]" ? author : undefined);

function head(b: Bookmark, m: Meta, view: View) {
  const author = named(b.author);
  const time = b.createdAt && html`<time datetime="${b.createdAt}">${when(b.createdAt, view)}</time>`;
  const avatar = m.subredditIcon ? html`<img class="avatar" src="${m.subredditIcon}" alt="" width="36" height="36" loading="lazy" />`
    : html`<span class="avatar" aria-hidden="true">${m.subreddit[0]}</span>`;
  if (view === "card")
    return html`<header class="reddit-head">${avatar}<b>r/${m.subreddit}</b>${author && html`<span class="meta">u/${author}</span>`}${time && html`<span class="meta reddit-time">${time}</span>`}</header>`;
  return html`<header class="reddit-head">${avatar}<span class="reddit-who">
    <a href="https://www.reddit.com/r/${m.subreddit}/">r/${m.subreddit}</a>
    <span class="meta">${author && html`<a href="https://www.reddit.com/user/${author}/">u/${author}</a>`}${time}</span>
  </span></header>`;
}

/** One image or video: its own shape, reserved by width/height before it loads. */
function still(a: Attachment, index: number, d: Media, view: View) {
  const [width, height] = d.width && d.height ? [d.width, d.height] : [16, 9];
  if (a.type === "video" && a.path)
    return html`<video src="${mediaSrc(a)}" width="${width}" height="${height}" muted loop playsinline preload="metadata" ${view === "detail" && html`controls`}></video>`;
  if (a.type === "video") return poster(index, d, view);
  const img = html`<img src="${mediaSrc(a)}" alt="${d.caption ?? ""}" width="${width}" height="${height}" loading="lazy" />`;
  return view === "detail" ? html`<a class="reddit-open" href="${a.url}">${img}</a>` : img;
}

function hosted(a: Attachment, index: number, d: Media, view: View) {
  if (view === "detail" && a.path)
    return html`<video src="${mediaSrc(a)}" poster="${d.poster}" width="${d.width ?? 16}" height="${d.height ?? 9}" controls preload="none"></video>`;
  return poster(index, d, view);
}

/** An unsaved video: the app saves and plays it on click in the opened post (see Plugin.render). */
function poster(index: number, d: Media, view: View) {
  return html`<div class="reddit-video" data-play="${view === "detail" ? index : ""}">
    ${d.poster ? html`<img src="${d.poster}" alt="" width="${d.width ?? 16}" height="${d.height ?? 9}" loading="lazy" />` : html`<span class="reddit-blank"></span>`}
    <span class="reddit-play">${icon("play", "Video")}</span>
    ${d.duration != null && html`<span class="reddit-badge">${duration(d.duration)}</span>`}
  </div>`;
}

/** A gallery: a 16:9 grid of up to four in the timeline ("+N" on the last), every item with its caption when opened. */
function gallery(b: Bookmark, m: Meta, view: View) {
  const items = m.media.flatMap((d, i) => (b.attachments[i] ? [{ d, a: b.attachments[i], i }] : []));
  if (view === "detail")
    return html`<div class="reddit-gallery">${items.map(({ a, d, i }) => html`<figure>${still(a, i, d, view)}${d.caption && html`<figcaption class="meta">${d.caption}</figcaption>`}</figure>`)}</div>`;
  const shown = items.slice(0, 4);
  return html`<div class="media reddit-grid reddit-n${shown.length}">${shown.map(({ a, d, i: index }, i) => html`<div class="reddit-cell">
    ${still(a, index, d, view)}${i === 3 && items.length > 4 && html`<span class="reddit-more">+${items.length - 4}</span>`}
  </div>`)}</div>`;
}

function preview(url: string, view: View, domain?: string, thumb?: Attachment, d?: Media) {
  const href = web(url);
  if (!href) return;
  const path = href.replace(/^https?:\/\/[^/]+\/?/, "");
  const image = thumb?.type === "image" && html`<img src="${mediaSrc(thumb)}" alt="" width="${d?.width ?? 16}" height="${d?.height ?? 9}" loading="lazy" />`;
  return html`<a class="reddit-link" href="${href}">
    ${image || html`<span class="reddit-glyph">${icon("link")}</span>`}
    <span class="reddit-link-text"><b>${domain ?? host(href)}</b>${path && html`<span class="meta">${path}</span>`}</span>
  </a>`;
}

/** Whatever the post carries besides text, decided by the data so crossposts render like their parent. */
function media(b: Bookmark, m: Meta, view: View) {
  const [a, d] = [b.attachments[0], m.media[0]];
  let content;
  if (m.link) content = preview(m.link.url, view, m.link.domain, a, d);
  else if (m.embedUrl) content = preview(m.embedUrl, view);
  else if (a && d && m.media.length > 1) content = gallery(b, m, view);
  else if (a && d) content = a.type === "video" && (d.poster || d.duration != null) ? hosted(a, 0, d, view) : still(a, 0, d, view);
  if (!content || m.link || m.embedUrl || !(m.nsfw || m.spoiler)) return content;
  return html`<div class="reddit-veiled">
    <details class="reddit-veil"><summary>${icon("hidden", m.nsfw ? "Show NSFW media" : "Show spoiler")}</summary></details>
    ${content}
  </div>`;
}

function poll(p: NonNullable<Meta["poll"]>) {
  const ends = p.endsAt != null && (p.endsAt > Date.now() ? `Ends ${day.format(p.endsAt)}` : "Closed");
  return html`<div class="reddit-poll">
    <ul>${p.options.map((o) => html`<li>${o}</li>`)}</ul>
    ${(p.totalVotes != null || ends) && html`<p class="meta">${p.totalVotes != null && html`<span>${full.format(p.totalVotes)} votes</span>`}${ends && html`<span>${ends}</span>`}</p>`}
  </div>`;
}

/** Reddit's own rendering when it was saved with the text; older records have only the Markdown. */
function prose(source?: string, rendered?: string) {
  const rich = rendered && articleContent(rendered, origin, { html: true, selector: ".md" }).content;
  if (rich || source?.trim()) return html`<div class="reddit-md" dir="auto">${rich ? new Html(rich) : markdown(source!)}</div>`;
}

function body(m: Meta) {
  if (m.deleted || m.removed) return html`<p class="reddit-gone">${m.deleted ? "Deleted" : "Removed"}</p>`;
  return prose(m.markdown, m.bodyHtml);
}

function chips(m: Meta) {
  return html`${m.flair?.text && html`<span class="reddit-chip">${m.flair.text}</span>`}${m.nsfw && html`<span class="reddit-chip">NSFW</span>`}${m.spoiler && html`<span class="reddit-chip">Spoiler</span>`}`;
}

/** The parent post's title, linked to its thread when opened. */
const thread = (parent: NonNullable<Meta["parentPost"]>, view: View) =>
  view === "detail" ? html`<a href="${parent.permalink}">${parent.title}</a>` : parent.title;

/** The original post in a box; its media closes the box edge to edge, as X does with a quoted post. */
function crosspost(b: Bookmark, m: Meta, parent: NonNullable<Meta["parentPost"]>, view: View) {
  const inner = media(b, m, view);
  return html`<div class="quote reddit-quote">
    <header class="reddit-head"><span class="avatar" aria-hidden="true">${parent.subreddit[0]}</span><b>r/${parent.subreddit}</b>${named(parent.author) && html`<span class="meta">u/${parent.author}</span>`}</header>
    ${parent.title && html`<p class="reddit-title" dir="auto">${thread(parent, view)}</p>`}
    ${prose(parent.markdown)}
    ${inner && (m.link || m.embedUrl ? inner : html`<div class="reddit-edge">${inner}</div>`)}
  </div>`;
}

const reply = (c: Comment) => html`<p class="meta"><a href="${c.url}">${named(c.author) ? "u/" + c.author : "Comment"}</a></p>${prose(c.markdown, c.bodyHtml)}`;

// The owner's own votes and saves are coloured, as on Reddit; zero shows as the bare icon.
function metrics(b: Bookmark, m: Meta, view: View) {
  const count = (name: keyof typeof ICONS, n: number | undefined, label: string, on = false) =>
    n != null && html`<span ${on && html`class="reddit-on"`} title="${full.format(n)} ${label}">${icon(name, label)}<b>${n ? compact.format(n) : ""}</b></span>`;
  const saved = b.collections.includes("Saved");
  return html`<footer class="metrics">
    ${count("score", m.score, "points", b.collections.includes("Upvoted"))}
    ${view === "detail" && m.upvoteRatio != null && html`<span>${Math.round(m.upvoteRatio * 100)}% upvoted</span>`}
    ${count("comments", m.commentCount, "comments")}
    ${!!m.awardCount && count("awards", m.awardCount, "awards")}
    ${saved && html`<span class="reddit-saved">${icon("saved", "Saved")}</span>`}
  </footer>`;
}

export default {
  id: "reddit",
  name: "Reddit",
  loginUrl,
  async whoami({ page }) {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const me = z.object({ data: z.object({ name: z.string(), icon_img: z.string().optional(), subreddit: z.object({ title: z.string() }).nullish() }) })
      .safeParse(await readJSON(page, origin + "/api/me.json")).data?.data;
    return me && { name: me.subreddit?.title || me.name, handle: "u/" + me.name, avatar: me.icon_img?.replaceAll("&amp;", "&") };
  },
  feeds: () => [
    { id: "saved", name: "Saved" },
    { id: "upvoted", name: "Upvoted" },
  ],
  sync,
  fetch: fetchItem,
  fromUrl(url, page) {
    const link = redditLink(url);
    if (!link) return;
    const challenge = /^(?:Reddit\s*[-–—]\s*)?Prove your humanity$/i.test(page.title.trim());
    const meta: Meta = { kind: link.externalId.startsWith("t1_") ? "comment" : "post", subreddit: link.subreddit ?? "",
      markdown: challenge ? "" : page.description ?? "", removed: false, deleted: false, media: [] };
    return { externalId: link.externalId, url: origin + link.path, title: challenge ? undefined : page.title, author: challenge ? undefined : page.author, text: meta.markdown, meta };
  },
  // One column: community line, title, then text / media / link, then the counts.
  css: `
.reddit-post > * + * { margin-top: 8px; }
.reddit-post > .reddit-head + * { margin-top: 6px; }
.plugin-body[data-view="detail"] .reddit-post > .reddit-head + * { margin-top: 12px; }
.reddit-post > :is(.media, img, video, a, .reddit-veiled, .reddit-video, .reddit-gallery, .reddit-poll, .quote) { margin-top: 12px; }
.reddit-post > .metrics { margin-top: 8px; }
.reddit-head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; white-space: nowrap; }
.reddit-head > * { overflow: hidden; text-overflow: ellipsis; }
.reddit-head > b { font-weight: 500; }
.plugin-body .reddit-head .meta { font-size: 13px; }
.plugin-body .reddit-head > .avatar { display: grid; place-items: center; width: 20px; height: 20px; color: var(--muted-foreground); font-size: 11px; font-weight: 600; text-transform: lowercase; }
.reddit-time { flex: none; }
.plugin-body[data-view="detail"] .reddit-head { gap: 12px; font-size: 14px; }
.plugin-body[data-view="detail"] .reddit-head > .avatar { width: 36px; height: 36px; font-size: 15px; }
.reddit-who { display: grid; }
.plugin-body .reddit-who a { color: inherit; }
.plugin-body .reddit-who > a { font-weight: 500; }
.reddit-who .meta { display: flex; gap: 8px; }
.plugin-body .reddit-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .reddit-title { font-size: 20px; line-height: 1.3; }
.reddit-chip { display: inline-block; margin-inline-start: 6px; padding: 0 8px; border: 1px solid var(--border); border-radius: 9999px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; font-weight: 500; line-height: 20px; vertical-align: 2px; white-space: nowrap; }
.reddit-context { display: flex; gap: 6px; align-items: baseline; color: var(--muted-foreground); font-size: 13px; }
.plugin-body .reddit-context .icon { flex: none; width: 14px; height: 14px; transform: translateY(2px); }
.plugin-body .reddit-context a { color: inherit; font-weight: 500; }
.plugin-body[data-view="card"] .reddit-context span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.reddit-md > * + * { margin-top: 0.6em; }
.reddit-md li + li { margin-top: 2px; }
/* style.css's :is(ul, ol) is bundled as :-webkit-any(), which outranks its own "ol" rule in WebKit. */
.plugin-body .reddit-md ol { list-style: decimal; }
.plugin-body .reddit-md pre code { padding: 0; background: none; }
.plugin-body[data-view="card"] .reddit-md { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6; overflow: hidden; font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.reddit-table { overflow-x: auto; }
.reddit-table :is(th, td) { padding: 4px 12px 4px 0; border-bottom: 1px solid var(--border); text-align: left; }
.reddit-gone { color: var(--muted-foreground); font-size: 14px; font-style: italic; }
.reddit-grid { aspect-ratio: 16 / 9; grid-template-rows: minmax(0, 1fr); }
.reddit-n3, .reddit-n4 { grid-template-rows: repeat(2, minmax(0, 1fr)); }
.reddit-n3 > :first-child { grid-row: span 2; }
.reddit-cell { position: relative; min-height: 0; background: var(--muted); }
.reddit-gallery { display: grid; gap: 12px; }
.reddit-gallery figcaption { margin-top: 6px; font-size: 13px; }
.reddit-video { position: relative; overflow: hidden; border-radius: 12px; background: var(--muted); }
.reddit-blank { display: block; aspect-ratio: 16 / 9; }
.reddit-open { display: block; }
.reddit-play, .reddit-badge, .reddit-more { position: absolute; color: #fff; background: rgb(0 0 0 / 0.65); }
.reddit-play { top: 50%; left: 50%; display: grid; place-items: center; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 9999px; }
.plugin-body .reddit-play .icon { width: 18px; height: 18px; fill: currentColor; stroke: none; }
.reddit-badge { left: 8px; bottom: 8px; padding: 0 4px; border-radius: 4px; font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.reddit-more { inset: 0; display: grid; place-items: center; font-size: 22px; }
.reddit-veiled { position: relative; overflow: hidden; border-radius: 12px; }
.reddit-veiled:has(> .reddit-veil:not([open])) > :not(.reddit-veil) { filter: blur(28px); transform: scale(1.2); }
.reddit-veil:not([open]) { position: absolute; inset: 0; z-index: 1; }
.reddit-veil[open] { display: none; }
.reddit-veil summary { display: grid; place-items: center; height: 100%; list-style: none; cursor: pointer; }
.reddit-veil summary::-webkit-details-marker { display: none; }
.plugin-body .reddit-veil .icon { box-sizing: content-box; width: 18px; height: 18px; padding: 11px; border-radius: 9999px; color: #fff; background: rgb(0 0 0 / 0.65); }
.plugin-body a.reddit-link { display: flex; flex-direction: row-reverse; align-items: center; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; color: inherit; text-decoration: none; }
.plugin-body a.reddit-link:hover { background: var(--accent); }
.plugin-body a.reddit-link img { flex: none; width: 96px; height: 72px; border-radius: 0; outline: none; border-left: 1px solid var(--border); }
.reddit-glyph { flex: none; display: grid; place-items: center; width: 40px; align-self: stretch; color: var(--muted-foreground); }
.reddit-link-text { display: grid; flex: 1; min-width: 0; padding: 10px 12px; font-size: 14px; line-height: 1.4; }
.reddit-link-text > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.reddit-link-text > b { font-weight: 500; }
.reddit-glyph + .reddit-link-text { padding-right: 0; }
.plugin-body[data-view="detail"] a.reddit-link { display: block; }
.plugin-body[data-view="detail"] a.reddit-link img { width: 100%; height: auto; max-height: 420px; border-left: 0; border-bottom: 1px solid var(--border); }
.plugin-body[data-view="detail"] .reddit-glyph { display: none; }
.plugin-body .reddit-poll ul { display: grid; gap: 6px; padding: 0; list-style: none; }
.reddit-poll li { padding: 6px 12px; border: 1px solid var(--border); border-radius: 8px; font-size: 14px; }
.plugin-body[data-view="card"] .reddit-poll li { padding: 2px 10px; font-size: 13px; }
.reddit-poll .meta { display: flex; gap: 12px; margin-top: 8px; font-size: 13px; }
.plugin-body .quote .reddit-head > .avatar { width: 16px; height: 16px; font-size: 10px; }
.plugin-body .quote .reddit-title { font-size: 14px; }
.plugin-body .quote .reddit-title a { color: inherit; }
.quote > * + * { margin-top: 6px; }
.reddit-quote { overflow: hidden; }
.reddit-quote > .reddit-edge { margin: 12px -12px -12px; border-top: 1px solid var(--border); }
.plugin-body .reddit-edge :is(img, video, .media, .reddit-video, .reddit-veiled) { border-radius: 0; outline: none; }
.plugin-body .reddit-replies { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border); }
.reddit-replies > h3 + * { margin-top: 12px; }
.plugin-body .metrics .reddit-on { color: var(--tag-orange); }
.plugin-body .reddit-on .icon, .plugin-body .reddit-saved .icon { fill: currentColor; }
.plugin-body .metrics .reddit-saved { color: var(--tag-blue); }
${threadCss}`,
  render(b, view) {
    const m = b.meta as Meta;
    const parent = m.parentPost;
    return html`<article class="reddit-post">
      ${head(b, m, view)}
      ${m.kind === "comment"
        ? parent && html`<p class="reddit-context">${icon("reply")}<span dir="auto">${thread(parent, view)}</span></p>`
        : html`<h3 class="reddit-title" dir="auto">${b.title}${chips(m)}</h3>`}
      ${body(m)}
      ${m.kind === "post" && parent ? crosspost(b, m, parent, view) : media(b, m, view)}
      ${m.poll && poll(m.poll)}
      ${metrics(b, m, view)}
      ${view === "detail" && !!m.replies?.length && html`<section class="reddit-replies">
        <h3>Comments</h3>${tree(m.replies, (c) => c.replies, reply, (c) => ({ name: named(c.author), avatar: c.avatarUrl }))}
      </section>`}
    </article>`;
  },
} satisfies Plugin;
