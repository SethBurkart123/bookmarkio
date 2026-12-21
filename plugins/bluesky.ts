import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import {
  blocks,
  definePlugin,
  mediaSrc,
  type Attachment,
  type Author,
  type Block,
  type Bookmark,
  type CommentNode,
  type Item,
  type MediaItem,
  type MetricItem,
  type PublicContext,
  type TextRun,
  type View,
} from "bookmarkio";

// Bluesky's AppView returns open-union views (`$type`); fields vary by embed kind.
type Raw = Record<string, any>;
type PostAuthor = { name: string; handle: string; avatar?: string; verified: boolean };
type Entity = { start: number; end: number; kind: "link" | "mention" | "hashtag"; url: string };
type Media = { attachment: number; type: "photo" | "video"; poster?: string; videoAttachment?: number; width?: number; height?: number; alt?: string };
type Post = {
  quoted?: Post; // One level of quoting, with media indexed into the same attachments.
  id: string;
  url: string;
  author: PostAuthor;
  text: string;
  createdAt: string;
  counts: { replies?: number; reposts?: number; likes?: number; quotes?: number };
  media: Media[];
  entities: Entity[];
  language?: string;
  replyingTo?: string;
  card?: { title?: string; description?: string; image?: string; url?: string };
};
export type Meta = Omit<Post, "id" | "url" | "createdAt"> & {
  // Entity offsets are UTF-16 indices into each post's own text, as in X's Meta.
  replies?: (Post & { parent: string })[];
  parents?: Post[]; // Ancestors in a mixed-author conversation, root to direct parent.
  thread?: Post[]; // Other posts in the author's self-reply chain, in reading order.
  threadIndex?: number; // Zero-based position of the focal post in the full chain.
};

const API = "https://public.api.bsky.app/xrpc/";
const POST_PATH = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)\/?$/i;
const web = (url?: string) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const profileUrl = (handle: string) => `https://bsky.app/profile/${handle}`;
const postUrl = (uri: string, handle: string) => `${profileUrl(handle)}/post/${uri.split("/").pop()}`;

function parsePost(url: URL): { actor: string; rkey: string } | undefined {
  if (!["bsky.app", "www.bsky.app"].includes(url.hostname)) return;
  const match = url.pathname.match(POST_PATH);
  if (!match) return;
  return { actor: decodeURIComponent(match[1]!), rkey: match[2]! };
}

async function api(ctx: PublicContext, method: string, params: Record<string, string>): Promise<Raw> {
  return ctx.json<Raw>(`${API}${method}?${new URLSearchParams(params)}`);
}

const parseAuthor = (a: Raw): PostAuthor => ({
  name: a.displayName || a.handle,
  handle: a.handle,
  avatar: a.avatar,
  verified: a.verification?.verifiedStatus === "valid",
});

const toAuthor = (a: PostAuthor): Author => ({
  name: a.name,
  handle: a.handle,
  url: profileUrl(a.handle),
  avatar: a.avatar,
  verified: a.verified,
});

/** Facets index UTF-8 bytes; the views slice JavaScript strings. */
function entities(text: string, facets: Raw[] = []): Entity[] {
  const bytes = new TextEncoder().encode(text);
  const at = (byte: number) => new TextDecoder().decode(bytes.subarray(0, byte)).length;
  return facets.flatMap((f): Entity[] => {
    const x = f.features?.[0] ?? {};
    const [kind, url]: [Entity["kind"]?, string?] = x.$type === "app.bsky.richtext.facet#link" ? ["link", x.uri]
      : x.$type === "app.bsky.richtext.facet#mention" ? ["mention", profileUrl(x.did)]
      : x.$type === "app.bsky.richtext.facet#tag" ? ["hashtag", `https://bsky.app/hashtag/${encodeURIComponent(x.tag)}`]
      : [];
    return kind && url ? [{ start: at(f.index.byteStart), end: at(f.index.byteEnd), kind, url }] : [];
  }).sort((a, b) => a.start - b.start);
}

/** A postView (thread node) or a viewRecord (quoted post): the record is `record` or `value`, the embed `embed` or `embeds[0]`. */
function parsePostView(v: Raw, attachments: Attachment[], nested = false): Post {
  const r = v.record ?? v.value ?? {};
  const p: Post = {
    id: v.uri,
    url: postUrl(v.uri, v.author.handle),
    author: parseAuthor(v.author),
    text: r.text ?? "",
    createdAt: r.createdAt,
    counts: { replies: v.replyCount, reposts: v.repostCount, likes: v.likeCount, quotes: v.quoteCount },
    media: [],
    entities: entities(r.text ?? "", r.facets),
    language: r.langs?.[0],
  };
  let e = v.embed ?? v.embeds?.[0];
  let quote = e?.$type === "app.bsky.embed.record#view" ? e.record : undefined;
  if (e?.$type === "app.bsky.embed.recordWithMedia#view") [quote, e] = [e.record?.record, e.media];
  for (const i of e?.images ?? []) {
    const width: number | undefined = i.aspectRatio?.width;
    const height: number | undefined = i.aspectRatio?.height;
    const alt: string | undefined = i.alt || undefined;
    const attachment = attachments.push({ type: "image", url: i.fullsize, width, height, alt }) - 1;
    p.media.push({ attachment, type: "photo", width, height, alt });
  }
  if (e?.$type === "app.bsky.embed.video#view" && (e.thumbnail || e.playlist)) {
    const width: number | undefined = e.aspectRatio?.width;
    const height: number | undefined = e.aspectRatio?.height;
    const alt: string | undefined = e.alt || undefined;
    const attachment = e.thumbnail ? attachments.push({ type: "image", url: e.thumbnail, width, height, alt }) - 1 : -1;
    const videoAttachment = e.playlist
      ? attachments.push({ type: "video", url: p.url, poster: e.thumbnail, width, height, alt }) - 1
      : undefined;
    p.media.push({ attachment, videoAttachment, type: "video", poster: e.thumbnail, width, height, alt });
  }
  if (e?.external) p.card = { title: e.external.title, description: e.external.description, image: e.external.thumb, url: e.external.uri };
  if (!nested && quote?.$type === "app.bsky.embed.record#viewRecord") p.quoted = parsePostView(quote, attachments, true);
  return p;
}

const attributed = (p: Post) => `${p.author.name} (@${p.author.handle}): ${p.text}`;

async function readThread(actor: string, rkey: string, ctx: PublicContext): Promise<Item<Meta>> {
  const did = actor.startsWith("did:") ? actor : (await api(ctx, "com.atproto.identity.resolveHandle", { handle: actor })).did;
  const { thread } = await api(ctx, "app.bsky.feed.getPostThread", { uri: `at://${did}/app.bsky.feed.post/${rkey}`, depth: "6", parentHeight: "10" });
  if (thread?.$type !== "app.bsky.feed.defs#threadViewPost") throw new Error(`Bluesky post unavailable: ${thread?.$type}`);
  const ancestors: Raw[] = [];
  for (let t = thread.parent; t?.post; t = t.parent) ancestors.unshift(t.post);
  const below: Raw[] = [];
  for (let t = thread; (t = t.replies?.find((r: Raw) => r.post?.author.did === did)); ) below.push(t.post);
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...focal } = parsePostView(thread.post, attachments);
  const parts = (views: Raw[]) => views.map((v) => parsePostView(v, attachments));
  const self = ancestors.every((a) => a.author.did === did);
  const meta: Meta = {
    ...focal,
    replyingTo: thread.parent?.post?.author.handle,
    parents: self ? undefined : parts(ancestors),
    thread: parts(self ? [...ancestors, ...below] : below),
    threadIndex: self ? ancestors.length : 0,
  };
  const chain = new Set(below);
  function collectReplies(node: Raw) {
    for (const child of node.replies ?? []) {
      if (!child.post) continue;
      if (!chain.has(child.post)) (meta.replies ??= []).push({ ...parsePostView(child.post, attachments), parent: node.post.uri });
      collectReplies(child);
    }
  }
  collectReplies(thread);
  const related = [...meta.parents ?? [], ...meta.thread ?? [], ...meta.replies ?? []].flatMap((p) => [p, ...(p.quoted ? [p.quoted] : [])]);
  return {
    externalId: id,
    url,
    createdAt,
    author: `${focal.author.name} (@${focal.author.handle})`,
    creator: toAuthor(focal.author),
    site: { name: "Bluesky" },
    attachments,
    meta,
    text: [focal.text, ...[focal.quoted, ...related].filter((p) => p !== undefined).map(attributed)].filter(Boolean).join("\n\n"),
  };
}

function toRuns(p: Post): TextRun[] {
  const runs: TextRun[] = [];
  let at = 0;
  for (const e of p.entities) {
    if (e.start < at || e.end > p.text.length) continue;
    if (e.start > at) runs.push(p.text.slice(at, e.start));
    const label = p.text.slice(e.start, e.end);
    const href = web(e.url);
    runs.push(href ? { text: label, url: href } : label);
    at = e.end;
  }
  if (at < p.text.length) runs.push(p.text.slice(at));
  return runs;
}

function mediaBlock(p: Post, b: Bookmark<Meta>, view: "card" | "detail"): Block | undefined {
  if (!p.media.length) return;
  const items: MediaItem[] = p.media.map((m) => {
    const image = b.attachments[m.attachment];
    const width = m.width ?? image?.width ?? 16;
    const height = m.height ?? image?.height ?? 9;
    const src = image?.type === "image" ? mediaSrc(image) : web(m.poster);
    if (m.type === "photo") {
      return { type: "image", src, width, height, alt: m.alt ?? image?.alt, url: image?.url };
    }
    const video = m.videoAttachment === undefined ? undefined : b.attachments[m.videoAttachment];
    if (view === "detail" && video?.path) {
      return { type: "video", src: mediaSrc(video), poster: src, width, height, alt: m.alt ?? video.alt };
    }
    return {
      type: "video",
      poster: src,
      width,
      height,
      alt: m.alt ?? video?.alt,
      playAttachment: view === "detail" && video?.type === "video" ? m.videoAttachment : "",
      url: p.url,
    };
  });
  return { kind: "media", items };
}

function cardBlock(card: NonNullable<Post["card"]>, view: "card" | "detail"): Block | undefined {
  const href = web(card.url);
  if (!href || !(card.title || card.image)) return;
  const domain = URL.parse(href)?.hostname.replace(/^www\./, "");
  return {
    kind: "link-card",
    url: href,
    title: card.title || domain || href,
    domain,
    description: view === "detail" ? card.description : undefined,
    image: web(card.image),
  };
}

function metricsBlock(p: Post): Block | undefined {
  const items: MetricItem[] = [];
  if (p.counts.replies != null) items.push({ icon: "reply", value: p.counts.replies, label: "Replies" });
  if (p.counts.reposts != null) items.push({ icon: "repost", value: p.counts.reposts, label: "Reposts" });
  if (p.counts.likes != null) items.push({ icon: "heart", value: p.counts.likes, label: "Likes" });
  if (p.counts.quotes != null) items.push({ icon: "quote", value: p.counts.quotes, label: "Quotes" });
  return items.length ? { kind: "metrics", items } : undefined;
}

function postBlocks(p: Post, b: Bookmark<Meta>, view: "card" | "detail", clamp?: number): Block[] {
  return blocks(
    p.text.trim() && { kind: "text", content: toRuns(p), lang: p.language, clamp },
    mediaBlock(p, b, view),
    p.card && cardBlock(p.card, view),
    p.quoted && {
      kind: "quote",
      view: {
        blocks: blocks(
          { kind: "header", author: toAuthor(p.quoted.author), time: p.quoted.createdAt, timeUrl: p.quoted.url },
          ...postBlocks(p.quoted, b, view),
        ),
      },
    },
  );
}

export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://bsky.app/*"],
  feeds: [{ id: "likes", name: "Likes" }, { id: "bookmarks", name: "Bookmarks" }, { id: "reposts", name: "Reposts" }],
  responses: [
    { id: "change", host: ".+", path: "^/xrpc/(com\\.atproto\\.repo\\.(createRecord|deleteRecord)|app\\.bsky\\.bookmark\\.(createBookmark|deleteBookmark))$", method: ["POST"], requestBody: ["record", "uri", "collection", "repo", "rkey"] },
    { id: "posts", host: ".+", path: "^/xrpc/app\\.bsky\\.(feed\\.get\\w+|bookmark\\.getBookmarks)$" },
  ],
  setup(cap) {
    const records = new Map<string, string>();
    function track(uri: string, id: string) {
      records.set(uri, id);
      if (records.size > 200) records.delete(records.keys().next().value!);
    }
    cap.onResponse("posts", r => {
      if (!successful(r)) return;
      visitRecords(r.json(), row => {
        if (!row.author?.handle || !row.record || !row.uri?.startsWith?.("at://") || !row.uri.includes("/app.bsky.feed.post/")) return;
        const attachments: Attachment[] = [];
        const { id, url, createdAt, ...meta } = parsePostView(row, attachments);
        for (const uri of [row.viewer?.like, row.viewer?.repost]) if (uri) track(uri, id);
        const feeds = [];
        if (row.viewer?.like) feeds.push("likes");
        if (row.viewer?.repost) feeds.push("reposts");
        if (row.viewer?.bookmarked || new URL(r.url).pathname.endsWith(".getBookmarks")) feeds.push("bookmarks");
        cap.seen({ externalId: id, url, createdAt, author: meta.author.name, creator: toAuthor(meta.author), text: meta.text, attachments, meta, partial: true }, false, feeds);
        return true;
      });
    });
    cap.onResponse("change", r => {
      if (!successful(r)) return;
      const req = r.requestJson() as Raw;
      if (!req) return;
      const bookmark = r.url.includes("app.bsky.bookmark.");
      const feed = bookmark ? "bookmarks" : req.collection === "app.bsky.feed.like" ? "likes" : req.collection === "app.bsky.feed.repost" ? "reposts" : undefined;
      if (!feed) return;
      if (req.repo?.startsWith?.("did:")) cap.identify({ handle: req.repo });
      const key = `at://${req.repo}/${req.collection}/${req.rkey}`;
      const id = bookmark ? req.uri : req.record?.subject?.uri ?? records.get(key);
      const match = typeof id === "string" && id.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([\w-]+)$/);
      if (!match) return;
      if (r.url.includes(".delete")) return cap.unsave(feed, id);
      const uri = (r.json() as Raw)?.uri;
      if (uri) track(uri, id);
      cap.saveRef(feed, id, postUrl(id, match[1]!));
    });
  },
});

export default definePlugin<Meta>({
  id: "bluesky",
  name: "Bluesky",
  site: "https://bsky.app",
  match(url) {
    const parsed = parsePost(url);
    if (!parsed) return;
    return {
      externalId: `at://${parsed.actor}/app.bsky.feed.post/${parsed.rkey}`,
      url: `${profileUrl(parsed.actor)}/post/${parsed.rkey}`,
    };
  },
  async read(url, ctx) {
    const parsed = parsePost(url);
    if (!parsed) return;
    try {
      return await readThread(parsed.actor, parsed.rkey, ctx);
    } catch (e) {
      console.warn(`Bluesky read ${url} from its page: ${e}`);
      const page = await ctx.page();
      const authorName = page.author ?? page.title;
      const meta: Meta = {
        author: { name: authorName, handle: parsed.actor, verified: false },
        text: page.description ?? "",
        entities: [],
        media: [],
        counts: {},
      };
      return {
        externalId: `at://${parsed.actor}/app.bsky.feed.post/${parsed.rkey}`,
        url: `${profileUrl(parsed.actor)}/post/${parsed.rkey}`,
        author: authorName,
        creator: { name: authorName, handle: parsed.actor, url: profileUrl(parsed.actor) },
        site: { name: "Bluesky" },
        createdAt: page.publishedAt,
        text: meta.text,
        attachments: [],
        meta,
      };
    }
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const fallbackAuthor: PostAuthor = {
      name: b.creator?.name ?? b.author ?? "Bluesky",
      handle: b.creator?.handle ?? "",
      avatar: b.creator?.avatar,
      verified: !!b.creator?.verified,
    };
    const p: Post = {
      author: m.author ?? fallbackAuthor,
      text: m.text ?? b.text ?? "",
      counts: m.counts ?? {},
      media: m.media ?? [],
      entities: m.entities ?? [],
      language: m.language,
      replyingTo: m.replyingTo,
      card: m.card,
      quoted: m.quoted,
      id: b.externalId,
      url: b.url,
      createdAt: b.createdAt ?? "",
    };
    const detail = view === "detail";

    if (!detail) {
      const replyTo = m.replyingTo && m.replyingTo !== p.author.handle ? m.replyingTo : undefined;
      return {
        blocks: blocks(
          replyTo && { kind: "context", icon: "reply-arrow", text: `@${replyTo}`, url: profileUrl(replyTo) },
          {
            kind: "header",
            author: toAuthor(p.author),
            time: p.createdAt,
            timeUrl: p.url,
            badge: m.thread?.length ? `${m.thread.length + 1} posts` : undefined,
          },
          ...postBlocks(p, b, "card", 3),
          metricsBlock(p),
        ),
      };
    }

    const at = Math.min(Math.max(m.threadIndex ?? 0, 0), m.thread?.length ?? 0);
    const selfChain = m.thread?.length ? [...m.thread.slice(0, at), p, ...m.thread.slice(at)] : [p];
    const parents = m.parents ?? [];
    const chain = [...parents, ...selfChain];
    const activeIndex = parents.length + (m.thread?.length ? at : 0);
    const replyTo = !parents.length && m.replyingTo && m.replyingTo !== p.author.handle ? m.replyingTo : undefined;

    const replies = m.replies ?? [];
    const replyIds = new Set(replies.map((r) => r.id));
    const children = Map.groupBy(replies, (r) => (replyIds.has(r.parent) ? r.parent : undefined));
    const toComment = (r: Post): CommentNode => {
      const nested = children.get(r.id);
      const extra = blocks(
        mediaBlock(r, b, "detail"),
        r.card && cardBlock(r.card, "detail"),
        r.quoted && {
          kind: "quote",
          view: {
            blocks: blocks(
              { kind: "header", author: toAuthor(r.quoted.author), time: r.quoted.createdAt, timeUrl: r.quoted.url },
              ...postBlocks(r.quoted, b, "detail"),
            ),
          },
        },
        metricsBlock(r),
      );
      return {
        id: r.id,
        author: r.author.name,
        authorUrl: profileUrl(r.author.handle),
        avatar: r.author.avatar,
        time: r.createdAt,
        timeUrl: r.url,
        badge: `@${r.author.handle}`,
        text: r.text.trim() ? toRuns(r) : undefined,
        blocks: extra.length ? extra : undefined,
        replies: nested?.length ? nested.map(toComment) : undefined,
      };
    };

    const topReplies = children.get(undefined)?.map(toComment) ?? [];

    if (chain.length > 1) {
      return {
        blocks: blocks(
          {
            kind: "thread",
            activeIndex,
            posts: chain.map((q) => ({
              blocks: blocks(
                { kind: "header", author: toAuthor(q.author), time: q.createdAt, timeUrl: q.url },
                ...postBlocks(q, b, "detail"),
                q === p && metricsBlock(p),
              ),
            })),
          },
          topReplies.length > 0 && { kind: "comments", title: "Replies", items: topReplies },
        ),
      };
    }

    return {
      blocks: blocks(
        replyTo && { kind: "context", icon: "reply-arrow", text: `@${replyTo}`, url: profileUrl(replyTo) },
        { kind: "header", author: toAuthor(p.author), time: p.createdAt, timeUrl: p.url },
        ...postBlocks(p, b, "detail"),
        metricsBlock(p),
        topReplies.length > 0 && { kind: "comments", title: "Replies", items: topReplies },
      ),
    };
  },
});
