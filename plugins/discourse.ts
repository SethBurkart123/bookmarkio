import {
  blocks,
  decodeHtml,
  definePlugin,
  mediaSrc,
  type Attachment,
  type Block,
  type Bookmark,
  type ChipItem,
  type CommentNode,
  type MetricItem,
  type PublicContext,
  type TextRun,
  type View,
} from "bookmarkio";

type Raw = Record<string, any>;
type Run = string | { text: string; href: string };
type TextBlock = { kind: "p" | "h" | "quote" | "code"; runs: Run[] };
type PostBlock = TextBlock | { kind: "media"; attachment: number; alt?: string; poster?: string };
type Post = { number: number; url: string; name: string; user: string; avatar?: string; createdAt: string; likes: number; blocks: PostBlock[] };
export type Meta = {
  host: string;
  category?: { name: string; color?: string };
  tags: string[];
  views: number;
  replies: number;
  likes: number;
  post: Post; // the first post, or the linked one
  top: Post[]; // loaded replies, ordered by likes
};

// /t/<id>[/<post>] and /t/<slug>/<id>[/<post>], under any path prefix (a forum in a subfolder).
const TOPIC = /^(.*?)\/t\/(?:(\d+)(?:\/(\d+))?|[^/]+\/(\d+)(?:\/(\d+))?)\/?$/;
const BLOCK = /^(p|li|h[1-6]|pre|blockquote|aside|div|table|tr|hr|details|summary)$/;
const VOID = /^(br|img|hr|input|source|wbr|meta|link)$/;
// The lightbox caption (file name, size) and onebox chrome are noise as text.
const SKIP = /class="[^"]*\b(meta|onebox-metadata|quote-controls)\b/;
const push = (runs: Run[], r: Run) => (typeof r === "string" && typeof runs.at(-1) === "string" ? (runs[runs.length - 1] += r) : runs.push(r));

type AttachFn = (type: Attachment["type"], url: string, extra?: Omit<Attachment, "type" | "url">) => number;

/** Discourse's cooked HTML as paragraphs, headings, quotes and code, with their links. */
function parseBlocks(cooked: string, base: string, attach: AttachFn): PostBlock[] {
  const out: PostBlock[] = [];
  const open: string[] = []; // open elements; a skipped one is "-name"
  let link: { text: string; href: string } | undefined;
  let next = true; // a block boundary passed
  let video: { poster?: string; width?: number; height?: number; hasSource: boolean } | undefined;
  const resolveUrl = (value: string | undefined) => {
    const u = value && URL.parse(decodeHtml(value), base);
    return u && /^https?:$/.test(u.protocol) ? u.href : undefined;
  };
  const target = (kind: TextBlock["kind"]): TextBlock => {
    let b = out.at(-1);
    if (next && kind === "quote" && b?.kind === "quote") push(b.runs, "\n\n");
    else if (next || b?.kind !== kind) out.push((b = { kind, runs: [] }));
    next = false;
    return b!;
  };
  const kind = (): TextBlock["kind"] =>
    open.includes("pre") ? "code" : open.some((e) => e === "blockquote" || e === "aside") ? "quote" : open.some((e) => /^h\d$/.test(e)) ? "h" : "p";
  for (const [, close, tag = "", attrs = "", text] of cooked.matchAll(/<(\/?)(\w+)([^>]*)>|<[^>]*>|([^<]+)/g)) {
    const name = tag.toLowerCase();
    if (text !== undefined) {
      if (open.some((e) => e[0] === "-")) continue;
      const k = kind();
      const s = k === "code" ? decodeHtml(text) : decodeHtml(text).replace(/\s+/g, " ");
      if (link) link.text += s;
      else if (s.trim() || (!next && out.at(-1)?.kind === k)) push(target(k).runs, s);
    } else if (name === "br") {
      const last = out.at(-1);
      if (!next && last && last.kind !== "media") push(last.runs, "\n");
    } else if (close) {
      const at = Math.max(open.lastIndexOf(name), open.lastIndexOf(`-${name}`));
      if (at >= 0) open.length = at;
      if (BLOCK.test(name)) next = true;
      if (name === "video") video = undefined;
      if (name === "a" && link) {
        const done = link;
        link = undefined;
        if (done.text.trim()) push(target(kind()).runs, done);
      }
    } else if (name) {
      if (!VOID.test(name)) open.push(SKIP.test(attrs) ? `-${name}` : name);
      if (BLOCK.test(name)) next = true;
      if (open.some((e) => e[0] === "-")) continue;
      const attr = (key: string) => attrs.match(new RegExp(`(?:^|\\s)${key}="([^"]*)"`))?.[1];
      const numAttr = (key: string) => {
        const n = Number(attr(key));
        return Number.isFinite(n) && n > 0 ? n : undefined;
      };
      const href = name === "a" && resolveUrl(attr("href"));
      if (href) link = { text: "", href };
      if (name === "video") video = { poster: resolveUrl(attr("poster")), width: numAttr("width"), height: numAttr("height"), hasSource: false };
      if (name === "img" || (video && !video.hasSource && (name === "video" || name === "source"))) {
        const src = resolveUrl(attr("src"));
        if (!src) continue;
        if (name !== "img") video!.hasSource = true;
        const altRaw = attr("alt");
        const alt = altRaw ? decodeHtml(altRaw) : undefined;
        const width = name === "img" ? numAttr("width") : video?.width;
        const height = name === "img" ? numAttr("height") : video?.height;
        const poster = name === "img" ? undefined : video?.poster;
        out.push({
          kind: "media",
          attachment: attach(name === "img" ? "image" : "video", src, { alt, poster, width, height }),
          alt,
          poster,
        });
        next = true;
      }
    }
  }
  for (const b of out) {
    if (b.kind === "media") continue;
    const [first, last] = [0, b.runs.length - 1];
    if (typeof b.runs[first] === "string") b.runs[first] = b.kind === "code" ? b.runs[first].replace(/^\n+/, "") : b.runs[first].trimStart();
    if (typeof b.runs[last] === "string") b.runs[last] = b.runs[last].trimEnd();
  }
  return out.filter((b) => b.kind === "media" || b.runs.some((r) => r !== ""));
}

const plain = (bs: PostBlock[]) =>
  bs.map((b) => (b.kind === "media" ? b.alt : b.runs.map((r) => (typeof r === "string" ? r : r.text)).join(""))).filter(Boolean).join("\n\n");

async function probeJson(ctx: PublicContext, url: string): Promise<Raw | undefined> {
  // Any site may have this path: a foreign one costs one short failed request before Links takes the link.
  const res = await ctx.fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  return res?.ok ? res.json().catch(() => undefined) : void (await res?.body?.cancel());
}

const parsePost = (p: Raw, topic: string, attach: AttachFn): Post => ({
  number: p.post_number,
  url: new URL(p.post_url || `${topic}/${p.post_number}`, topic).href,
  name: p.name || p.username,
  user: p.username,
  createdAt: p.created_at,
  avatar: p.avatar_template ? new URL(String(p.avatar_template).replace("{size}", "96"), topic).href : undefined,
  likes: p.actions_summary?.find((a: Raw) => a.id === 2)?.count ?? 0,
  blocks: parseBlocks(p.cooked, topic, attach),
});

const toRuns = (runs: Run[], bold = false): TextRun[] =>
  runs.map((r) =>
    typeof r === "string"
      ? bold ? { text: r, bold: true } : r
      : { text: r.text, url: r.href, ...(bold ? { bold: true } : {}) },
  );

function renderPostBlocks(bs: PostBlock[], bookmark: Bookmark<Meta>): Block[] {
  return blocks(
    ...bs.map((b): Block | undefined => {
      if (b.kind === "media") {
        const a = bookmark.attachments[b.attachment];
        if (!a) return;
        if (a.type === "image") {
          return {
            kind: "media",
            items: [{ type: "image", src: mediaSrc(a), alt: b.alt ?? a.alt, width: a.width, height: a.height }],
          };
        }
        if (a.path) {
          return {
            kind: "media",
            items: [{ type: "video", src: mediaSrc(a), poster: b.poster ?? a.poster, width: a.width, height: a.height }],
          };
        }
        return {
          kind: "media",
          items: [{ type: "video", poster: b.poster ?? a.poster, width: a.width, height: a.height, playAttachment: b.attachment, url: bookmark.url }],
        };
      }
      if (b.kind === "code") {
        return { kind: "code", code: b.runs.map((r) => (typeof r === "string" ? r : r.text)).join("") };
      }
      if (b.kind === "quote") {
        return { kind: "quote", view: { blocks: [{ kind: "text", content: toRuns(b.runs) }] } };
      }
      if (b.kind === "h") {
        return { kind: "text", content: toRuns(b.runs, true) };
      }
      return { kind: "text", content: toRuns(b.runs) };
    }),
  );
}

export default definePlugin<Meta>({
  id: "discourse",
  name: "Discourse",
  site: "https://www.discourse.org",
  // Any host may run Discourse: check path shape synchronously, then probe the topic JSON.
  async probe(url, ctx) {
    const m = url.pathname.match(TOPIC);
    if (!m) return;
    const base = url.origin + m[1];
    const n = Number(m[3] ?? m[5] ?? 1);
    const t = await probeJson(ctx, `${base}/t/${m[2] ?? m[4]}${n > 1 ? `/${n}` : ""}.json`);
    const posts: Raw[] | undefined = t?.post_stream?.posts;
    if (!t || !Array.isArray(posts) || typeof t.fancy_title !== "string" || typeof t.posts_count !== "number" || !posts.every((p) => typeof p?.cooked === "string")) return;
    const focal = posts.find((p) => p.post_number === n) ?? posts[0];
    if (!focal) return;
    const c = t.category_id != null ? (await probeJson(ctx, `${base}/c/${t.category_id}/show.json`))?.category : undefined;
    const topic = `${base}/t/${t.slug || "topic"}/${t.id}`;
    const attachments: Attachment[] = [];
    const indices = new Map<string, number>();
    const attach: AttachFn = (type, mediaUrl, extra) => {
      const key = `${type}:${mediaUrl}`;
      const existing = indices.get(key);
      if (existing !== undefined) return existing;
      const index = attachments.push({ type, url: mediaUrl, ...extra }) - 1;
      indices.set(key, index);
      return index;
    };
    if (t.image_url) attach("image", new URL(t.image_url, url.origin).href);
    const meta: Meta = {
      host: url.hostname,
      category: typeof c?.name === "string" ? { name: c.name, color: /^[\da-f]{6}$/i.test(c.color) ? c.color : undefined } : undefined,
      tags: (t.tags ?? []).map((g: string | Raw) => (typeof g === "string" ? g : g.name)),
      views: t.views ?? 0,
      replies: Math.max(0, t.posts_count - 1),
      likes: t.like_count ?? 0,
      post: parsePost(focal, topic, attach),
      top: posts
        .filter((p) => p !== focal && p.post_number > 1 && p.post_type === 1)
        .map((p) => parsePost(p, topic, attach))
        .sort((a, b) => b.likes - a.likes),
    };
    const suffix = n > 1 ? `/${n}` : "";
    return {
      externalId: `${base}/t/${t.id}${suffix}`,
      url: topic + suffix,
      title: t.title,
      author: meta.post.user,
      creator: {
        name: meta.post.name,
        handle: meta.post.user,
        url: `${base}/u/${encodeURIComponent(meta.post.user)}`,
        avatar: meta.post.avatar,
      },
      site: { name: url.hostname },
      createdAt: meta.post.createdAt,
      text: [meta.post, ...meta.top].map((p) => plain(p.blocks)).join("\n\n"),
      attachments,
      meta,
    };
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const host = m.host ?? b.site?.name ?? URL.parse(b.url)?.hostname ?? "Discourse";
    const post = m.post;
    const top = m.top ?? [];
    const tags = m.tags ?? [];
    const image = b.attachments[0];
    const hasInlineCover = [post, ...top].some((p) => p?.blocks.some((block) => block.kind === "media" && block.attachment === 0));
    const chips: ChipItem[] = [
      ...(m.category ? [{ label: m.category.name, color: m.category.color }] : []),
      ...tags.map((label) => ({ label })),
    ];
    const metrics: MetricItem[] = [
      ...(m.views != null ? [{ icon: "eye" as const, value: m.views, label: "views" }] : []),
      ...(m.replies != null ? [{ icon: "reply" as const, value: m.replies, label: "replies" }] : []),
      ...(m.likes != null ? [{ icon: "heart" as const, value: m.likes, label: "likes" }] : []),
      ...(view === "card" ? [...(post?.user ? [{ label: post.user }] : []), ...(b.createdAt ? [{ time: b.createdAt }] : [])] : []),
    ];
    const excerpt = post ? plain(post.blocks) : b.text;
    const replies: CommentNode[] = top.map((p) => ({
      id: String(p.number),
      author: p.name,
      avatar: p.avatar,
      time: p.createdAt,
      timeUrl: p.url,
      badge: p.name !== p.user ? `@${p.user}` : undefined,
      score: p.likes > 0 ? p.likes : undefined,
      blocks: renderPostBlocks(p.blocks, b),
    }));

    return {
      blocks: blocks(
        view === "card"
          ? { kind: "header", site: { name: host } }
          : { kind: "context", icon: "globe", text: host },
        chips.length > 0 && { kind: "chips", items: chips, singleLine: view === "card" },
        b.title && { kind: "title", text: b.title, url: b.url },
        view === "detail" && post && {
          kind: "header",
          author: { name: post.name, handle: post.name !== post.user ? post.user : undefined, avatar: post.avatar },
          time: post.createdAt,
          timeUrl: post.url,
        },
        view === "card"
          ? excerpt && { kind: "text", content: excerpt, clamp: 3 }
          : undefined,
        ...(view === "detail" && post ? renderPostBlocks(post.blocks, b) : []),
        image?.type === "image" && (view === "card" || !hasInlineCover) && {
          kind: "media",
          items: [{ type: "image", src: mediaSrc(image), width: image.width ?? 16, height: image.height ?? 9 }],
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && replies.length > 0 && { kind: "comments", title: "Replies", items: replies },
      ),
    };
  },
});
