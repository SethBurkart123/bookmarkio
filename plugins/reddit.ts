import { defineCapture, successful } from "bookmarkio/capture";
import { z } from "zod";
import {
  articleContent,
  articleText,
  blocks,
  definePlugin,
  formatDate,
  formatDuration,
  formatFull,
  html,
  mediaSrc,
  NeedsAuth,
  type Attachment,
  type Block,
  type Bookmark,
  type ChipItem,
  type CommentNode,
  type Item,
  type MediaItem,
  type MetricItem,
  type SyncContext,
  type View,
} from "bookmarkio";

const origin = "https://www.reddit.com";
const loginUrl = origin + "/user/me/saved/";

type Comment = { author?: string; avatarUrl?: string; url: string; markdown: string; bodyHtml?: string; replies: Comment[] };
export type Meta = {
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

const named = (author?: string) => (author && author !== "[deleted]" ? author : undefined);

function item({ kind, data: d }: z.infer<typeof listing>["data"]["children"][number]): Item<Meta> {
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
    kind: comment ? "comment" : "post",
    markdown,
    bodyHtml: (comment ? d.body_html : d.selftext_html) ?? undefined,
    subreddit: d.subreddit,
    subredditIcon: mediaUrl(d.sr_detail?.community_icon, d.sr_detail?.icon_img, d.subreddit_icon),
    postType: comment ? undefined : parent || d.crosspost_parent ? "crosspost" : type,
    score: d.score ?? undefined,
    upvoteRatio: d.upvote_ratio ?? undefined,
    commentCount: d.num_comments ?? undefined,
    awardCount: d.total_awards_received ?? undefined,
    flair: d.link_flair_text ? {
      text: d.link_flair_text,
      background: d.link_flair_background_color || undefined,
      color: d.link_flair_text_color || undefined,
    } : undefined,
    nsfw: d.over_18 ?? undefined,
    spoiler: d.spoiler ?? undefined,
    locked: d.locked ?? undefined,
    archived: d.archived ?? undefined,
    removed: markdown.trim() === "[removed]" || (!!d.removed_by_category && d.removed_by_category !== "deleted"),
    deleted: markdown.trim() === "[deleted]" || d.removed_by_category === "deleted",
    media: [],
  };
  if (comment) {
    if (!d.link_id || !title) throw new Error("Reddit comment is missing parent post identity");
    meta.parentPost = {
      id: d.link_id,
      title,
      permalink: permalink(d.link_permalink || url.replace(/\/[^/]+\/?$/, "/")),
      subreddit: d.subreddit,
      author: d.link_author ?? undefined,
    };
  } else if (parent) {
    meta.parentPost = {
      id: parent.name,
      title: parent.title ?? "",
      permalink: permalink(parent.permalink),
      subreddit: parent.subreddit,
      author: parent.author ?? undefined,
      markdown: parent.selftext ?? undefined,
    };
  }
  const attachments: Attachment[] = [];
  function attach(type: Attachment["type"], details: Meta["media"][number]) {
    attachments.push({
      type,
      url: details.url,
      width: details.width,
      height: details.height,
      alt: details.caption,
      poster: details.poster,
      duration: details.duration,
    });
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
      attach("video", {
        url: mediaUrl(hosted?.fallback_url) ?? permalink(post.permalink),
        poster,
        duration: hosted?.duration ?? undefined,
        width: hosted?.width ?? undefined,
        height: hosted?.height ?? undefined,
      });
    } else {
      if (media?.oembed) meta.embedUrl = target ?? media.oembed.url ?? undefined;
      const link = meta.embedUrl ?? (type === "link" ? target : undefined);
      if (link) meta.link = { url: link, domain: post.domain ?? undefined };
      const asset = type === "image" ? mediaUrl(target) ?? poster : poster;
      if (asset) attach("image", { url: asset, width: preview?.width ?? undefined, height: preview?.height ?? undefined });
    }
    if (post.poll_data) meta.poll = {
      options: post.poll_data.options.map(o => o.text),
      totalVotes: post.poll_data.total_vote_count ?? undefined,
      endsAt: post.poll_data.voting_end_timestamp ?? undefined,
    };
  }
  const text = [markdown, parent?.selftext].filter(Boolean).map(s =>
    Bun.markdown.ansi(s!, { colors: false, columns: 0 }).trim());
  const authorName = named(d.author ?? undefined);
  return {
    externalId: d.name,
    url,
    title: title ?? undefined,
    author: d.author ?? undefined,
    creator: authorName ? { name: `u/${authorName}`, handle: authorName, url: `${origin}/user/${authorName}/` } : undefined,
    createdAt: d.created_utc == null ? undefined : new Date(d.created_utc * 1000).toISOString(),
    text: [...text, parent?.title, meta.link?.url, meta.link?.domain, ...(meta.poll?.options ?? [])].filter(Boolean).join("\n\n"),
    attachments,
    meta,
  };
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
  return {
    path: path.replace(/\/$/, ""),
    subreddit,
    post: post!.toLowerCase(),
    externalId: comment ? "t1_" + comment.toLowerCase() : "t3_" + post!.toLowerCase(),
  };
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
    entry = {
      kind: "t1",
      data: {
        ...reply.data,
        link_id: post.data.name,
        link_title: post.data.title,
        link_permalink: post.data.permalink,
        link_author: post.data.author,
        sr_detail: reply.data.sr_detail ?? post.data.sr_detail,
      },
    };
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

// ---- views ----

type ViewMode = "card" | "detail";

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
const markdownHtml = (source: string) => Bun.markdown.render(redditisms(source), {
  text: escape,
  paragraph: tag("p"),
  heading: (c) => `<p><strong>${c}</strong></p>`,
  blockquote: tag("blockquote"),
  code: (c) => `<pre><code>${c}</code></pre>`,
  list: (c, m) => (m.ordered ? `<ol start="${m.start ?? 1}">${c}</ol>` : `<ul>${c}</ul>`),
  listItem: tag("li"),
  hr: () => "<hr>",
  strong: tag("strong"),
  emphasis: tag("em"),
  strikethrough: tag("del"),
  codespan: tag("code"),
  link,
  image: (alt, { src }) => link(alt || escape(src), { href: src }),
  html: () => "",
  table: (c) => `<table>${c}</table>`,
  thead: tag("thead"),
  tbody: tag("tbody"),
  tr: tag("tr"),
  th: tag("th"),
  td: tag("td"),
}, { autolinks: true, permissiveAtxHeaders: true });

const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;

function proseHtml(source?: string, rendered?: string): string | undefined {
  const rich = rendered && articleContent(rendered, origin, { html: true, selector: ".md" }).content;
  if (rich) return rich;
  if (source?.trim()) return markdownHtml(source);
}

function proseBlock(source: string | undefined, rendered: string | undefined, view: ViewMode): Block | undefined {
  const content = proseHtml(source, rendered);
  if (!content) return;
  if (view === "card") {
    const plain = articleText(content).trim();
    return plain ? { kind: "text", content: plain, clamp: 6 } : undefined;
  }
  return { kind: "article", html: content };
}

function bodyBlock(m: Meta, view: ViewMode): Block | undefined {
  if (m.deleted || m.removed) {
    return { kind: "text", content: m.deleted ? "Deleted" : "Removed", tone: "muted", italic: true };
  }
  return proseBlock(m.markdown, m.bodyHtml, view);
}

function mediaOrLinkBlock(b: Bookmark<Meta>, m: Meta, view: ViewMode): Block | undefined {
  if (m.link || m.embedUrl) {
    const raw = m.link?.url ?? m.embedUrl!;
    const href = web(raw);
    if (!href) return;
    const domain = m.link?.domain ?? host(href);
    const path = href.replace(/^https?:\/\/[^/]+\/?/, "");
    const thumb = b.attachments[0]?.type === "image" ? mediaSrc(b.attachments[0]) : undefined;
    return {
      kind: "link-card",
      url: href,
      title: domain,
      description: path || undefined,
      image: thumb,
      compact: view === "card" ? true : undefined,
    };
  }
  const allItems = (m.media ?? []).flatMap((d, i): MediaItem[] => {
    const a = b.attachments[i];
    if (!a) return [];
    const width = d.width ?? a.width;
    const height = d.height ?? a.height;
    if (a.type === "video") {
      const isHosted = !!(d.poster || d.duration != null);
      const saved = !!a.path && (view === "detail" || !isHosted);
      return [{
        type: "video",
        src: saved ? mediaSrc(a) : undefined,
        poster: d.poster ?? a.poster,
        width,
        height,
        caption: view === "detail" ? d.caption : undefined,
        badge: d.duration != null ? formatDuration(Math.round(d.duration)) : undefined,
        playAttachment: saved ? undefined : view === "detail" ? i : "",
        loop: !isHosted || undefined,
        muted: !isHosted || undefined,
      }];
    }
    return [{
      type: "image",
      src: mediaSrc(a),
      alt: d.caption ?? a.alt,
      caption: view === "detail" ? d.caption : undefined,
      width,
      height,
      url: view === "detail" ? a.url : undefined,
    }];
  });
  if (!allItems.length) return;
  const shown = view === "card" ? allItems.slice(0, 4) : allItems;
  const spoiler = m.nsfw ? "Show NSFW media" : m.spoiler ? "Show spoiler" : undefined;
  return {
    kind: "media",
    items: shown,
    layout: view === "detail" && shown.length > 1 ? "gallery" : "grid",
    spoiler,
  };
}

function pollBlock(p: NonNullable<Meta["poll"]>): Block {
  const ends = p.endsAt != null ? (p.endsAt > Date.now() ? `Ends ${formatDate(new Date(p.endsAt))}` : "Closed") : undefined;
  const footer = [p.totalVotes != null ? `${formatFull(p.totalVotes)} votes` : undefined, ends].filter(Boolean).join(" · ") || undefined;
  return {
    kind: "poll",
    options: p.options.map((label) => ({ label })),
    footer,
  };
}

function commentNode(c: Comment): CommentNode {
  const author = named(c.author);
  return {
    author: author ? `u/${author}` : "Comment",
    authorUrl: c.url,
    avatar: c.avatarUrl,
    html: proseHtml(c.markdown, c.bodyHtml),
    replies: c.replies.map(commentNode),
  };
}

function metricsBlock(b: Bookmark<Meta>, m: Meta, view: ViewMode): Block | undefined {
  const upvoted = b.collections.includes("Upvoted");
  const saved = b.collections.includes("Saved");
  const items: MetricItem[] = [
    ...(m.score != null
      ? [{
          icon: "upvote" as const,
          value: m.score,
          label: "points",
          active: upvoted || undefined,
          tone: upvoted ? ("orange" as const) : undefined,
        }]
      : []),
    ...(view === "detail" && m.upvoteRatio != null
      ? [{ label: `${Math.round(m.upvoteRatio * 100)}% upvoted` }]
      : []),
    ...(m.commentCount != null
      ? [{ icon: "reply" as const, value: m.commentCount, label: "comments" }]
      : []),
    ...(m.awardCount
      ? [{ icon: "award" as const, value: m.awardCount, label: "awards" }]
      : []),
    ...(saved
      ? [{ icon: "bookmark" as const, label: "Saved", active: true, tone: "blue" as const }]
      : []),
  ];
  return items.length ? { kind: "metrics", items } : undefined;
}

export const capture = defineCapture({
  matches: ["https://www.reddit.com/*", "https://old.reddit.com/*", "https://reddit.com/*"],
  feeds: [{ id: "saved", name: "Saved", icon: "bookmark" }, { id: "upvoted", name: "Upvoted", icon: "upvote" }],
  responses: [{ id: "action", host: "^(?:[\\w-]+\\.)?reddit\\.com$", path: "^/(?:api/(?:un)?save|api/vote|svc/shreddit/graphql|graphql|)$", method: ["POST"], requestBody: ["operationName", "variables", "id", "dir", "direction"] }],
  setup(cap) {
    cap.observe('.user > a[href*="/user/"], shreddit-user-drawer', el => {
      const handle = el.getAttribute("username") ?? el.getAttribute("href")?.match(/\/user\/([\w-]+)/)?.[1];
      if (handle) cap.identify({ handle });
    });
    function read(el: Element) {
      const id = el.getAttribute("data-fullname") || el.id;
      if (!/^t[13]_[a-z0-9]+$/i.test(id)) return;
      const path = el.getAttribute("permalink") ?? el.getAttribute("data-permalink") ?? el.querySelector("a.bylink")?.getAttribute("href");
      const url = path && URL.parse(path, origin);
      if (!url || !redditLink(url)) return;
      const title = el.getAttribute("post-title") ?? el.querySelector("a.title")?.textContent?.trim();
      const author = el.getAttribute("author") ?? el.getAttribute("data-author") ?? undefined;
      const text = el.querySelector('[slot="text-body"], [slot="comment"], .usertext-body')?.textContent?.trim() ?? "";
      return { externalId: id, url: url.href, title, author, text: text || title || url.href, partial: true as const,
        meta: { kind: id.startsWith("t1") ? "comment" : "post", subreddit: el.getAttribute("subreddit-prefixed-name")?.replace(/^r\//, "") ?? "", markdown: text } };
    }
    cap.observe("shreddit-post, shreddit-comment, .thing[data-fullname]", el => {
      const post = read(el);
      if (!post) return;
      const feeds = [];
      if (el.getAttribute("saved") === "true" || el.classList.contains("saved") || el.querySelector(".save-button .unsave")) feeds.push("saved");
      if (el.getAttribute("vote-state") === "UP" || el.classList.contains("likes")) feeds.push("upvoted");
      cap.seen(post, false, feeds);
    });
    cap.onResponse("action", r => {
      if (!successful(r)) return;
      const req = r.requestJson() as Record<string, any>;
      const input = req?.variables?.input ?? req?.variables ?? req;
      const id = input?.id ?? input?.thingId ?? input?.postId ?? input?.commentId;
      if (!/^t[13]_[a-z0-9]+$/i.test(id)) return;
      const op = String(req.operationName ?? req.id ?? "").toLowerCase();
      const path = new URL(r.url).pathname;
      const vote = path === "/api/vote" || /^(?:client_)?(?:cast)?vote(?:post|comment)?(?:mutation)?$/.test(op);
      if (!vote && !/\/api\/(un)?save$/.test(path) && !/^(?:client_)?(?:un)?save(post|comment|thing)?(mutation)?$/.test(op)) return;
      const dir = input.dir ?? input.direction ?? input.voteState;
      if (vote && dir == null) return;
      const add = vote ? /^(1|up|upvote|upvoted)$/i.test(String(dir)) : !path.endsWith("/unsave") && !op.includes("unsave") && input.isSaved !== false;
      const feed = vote ? "upvoted" : "saved";
      if (!add) return cap.unsave(feed, id);
      const el = document.getElementById(id) ?? document.querySelector('[data-fullname="' + id + '"]');
      const post = el && read(el);
      if (post) cap.save(feed, post, true);
      else cap.saveRef(feed, id, origin + (id.startsWith("t3_") ? "/comments/" + id.slice(3) : "/api/info?id=" + id));
    });
  },
});

export default definePlugin<Meta>({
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
    { id: "saved", name: "Saved", icon: "bookmark" },
    { id: "upvoted", name: "Upvoted", icon: "upvote" },
  ],
  sync,
  fetch: fetchItem,
  match(url) {
    const link = redditLink(url);
    return link ? { externalId: link.externalId, url: origin + link.path } : undefined;
  },
  async read(url, ctx) {
    const link = redditLink(url);
    if (!link) return;
    const page = await ctx.page();
    const challenge = /^(?:Reddit\s*[-–—]\s*)?Prove your humanity$/i.test(page.title.trim());
    const meta: Meta = {
      kind: link.externalId.startsWith("t1_") ? "comment" : "post",
      subreddit: link.subreddit ?? "",
      markdown: challenge ? "" : page.description ?? "",
      removed: false,
      deleted: false,
      media: [],
    };
    const author = challenge ? undefined : page.author;
    const cleanAuthor = named(author);
    return {
      externalId: link.externalId,
      url: origin + link.path,
      title: challenge ? undefined : page.title,
      author,
      creator: cleanAuthor ? { name: `u/${cleanAuthor}`, handle: cleanAuthor, url: `${origin}/user/${cleanAuthor}/` } : undefined,
      text: meta.markdown,
      meta,
    };
  },
  render(b, view): View {
    const m = b.meta;
    const parent = m.parentPost;
    const author = named(b.author);
    const titleChips: ChipItem[] = [
      ...(m.flair?.text ? [{ label: m.flair.text }] : []),
      ...(m.nsfw ? [{ label: "NSFW", tone: "red" as const }] : []),
      ...(m.spoiler ? [{ label: "Spoiler", tone: "orange" as const }] : []),
    ];

    const crosspostBlock: Block | undefined = m.kind === "post" && parent
      ? {
          kind: "quote",
          view: {
            blocks: blocks(
              {
                kind: "header",
                author: { name: `r/${parent.subreddit}` },
                subtitle: named(parent.author) ? `u/${parent.author}` : undefined,
              },
              parent.title && {
                kind: "title",
                text: parent.title,
                url: view === "detail" ? parent.permalink : undefined,
              },
              proseBlock(parent.markdown, undefined, view),
              mediaOrLinkBlock(b, m, view),
            ),
          },
        }
      : undefined;

    return {
      blocks: blocks(
        {
          kind: "header",
          author: {
            name: `r/${m.subreddit}`,
            url: view === "detail" ? `${origin}/r/${m.subreddit}/` : undefined,
            avatar: m.subredditIcon,
          },
          subtitle: author ? `u/${author}` : undefined,
          time: b.createdAt,
        },
        m.kind === "comment"
          ? parent && {
              kind: "context",
              icon: "reply-arrow",
              text: parent.title,
              url: view === "detail" ? parent.permalink : undefined,
            }
          : b.title && {
              kind: "title",
              text: b.title,
              chips: titleChips.length > 0 ? titleChips : undefined,
            },
        bodyBlock(m, view),
        crosspostBlock ?? mediaOrLinkBlock(b, m, view),
        m.poll && pollBlock(m.poll),
        metricsBlock(b, m, view),
        view === "detail" && !!m.replies?.length && {
          kind: "comments",
          title: "Comments",
          items: m.replies.map(commentNode),
        },
      ),
    };
  },
});
