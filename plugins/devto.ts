import {
  blocks,
  decodeHtml,
  definePlugin,
  mediaSrc,
  type Attachment,
  type Block,
  type CommentNode,
  type Item,
  type MetricItem,
  type PublicContext,
  type View,
} from "bookmarkio";

type LegacyBlock = { tag: "p" | "h" | "pre"; text: string };
export type Meta = {
  user: string; // username, for the profile link
  avatar?: string;
  description?: string;
  tags: string[];
  reactions?: number;
  comments?: number;
  minutes?: number; // reading time
  content?: string;
  cover?: string;
  discussion?: Comment[];
  body?: LegacyBlock[];
};

type Comment = {
  id: string;
  author?: string;
  user?: string;
  date?: string;
  content?: string;
  replies: Comment[];
};
type CommentResponse = {
  id_code?: string;
  body_html?: string;
  created_at?: string;
  user?: { name?: string; username?: string };
  children?: CommentResponse[];
};
type Article = {
  id?: number;
  title: string;
  description?: string;
  cover_image?: string | null;
  tags?: string[];
  public_reactions_count?: number;
  comments_count?: number;
  reading_time_minutes?: number;
  published_at?: string;
  body_markdown?: string;
  body_html?: string;
  user?: { name?: string; username?: string; profile_image_90?: string };
};

const RESERVED = new Set(["t", "top", "latest", "search", "api", "p", "settings", "dashboard", "enter", "tags", "badge", "listings", "videos", "pod"]);

function parsePath(url: URL): string | undefined {
  const [, user, slug, rest] = url.pathname.split("/");
  if (!/^(www\.)?dev\.to$/.test(url.hostname) || !user || !slug || rest !== undefined || RESERVED.has(user) || slug === "comments") return;
  return `${user.toLowerCase()}/${slug}`;
}

function rewriteMedia(content: string, attachments: Attachment[]): string {
  const saved = new Map(attachments.filter((a) => a.path).map((a) => [a.url, mediaSrc(a)]));
  if (!saved.size) return content;
  return content.replace(/\b(src|poster)="([^"]+)"/g, (m, attr: string, url: string) => {
    const local = saved.get(decodeHtml(url));
    return local ? `${attr}="${local}"` : m;
  });
}

async function readArticle(path: string, ctx: PublicContext): Promise<Item<Meta>> {
  const a = await ctx.json<Article>(`https://dev.to/api/articles/${path}`);
  if (typeof a.title !== "string") throw new Error("Unexpected DEV article");
  const url = `https://dev.to/${path}`;
  const rich = a.body_html?.trim()
    ? ctx.article(a.body_html, url, { html: true })
    : ctx.article((a.body_markdown ?? "").replace(/^\s*\{%.*?%\}\s*$/gm, ""), url);
  const cover = a.cover_image ?? undefined;
  const attachments = new Map<string, Attachment>();
  if (cover) attachments.set(cover, { type: "image", url: cover });
  for (const media of rich.attachments) attachments.set(media.url, media);
  const commentText: string[] = [];
  function parseComment(raw: CommentResponse): Comment[] {
    if (!raw || typeof raw.id_code !== "string") return [];
    const body = ctx.article(typeof raw.body_html === "string" ? raw.body_html : "", url, { html: true });
    if (body.text) commentText.push(body.text);
    for (const media of body.attachments) attachments.set(media.url, media);
    return [{
      id: raw.id_code,
      author: raw.user?.name,
      user: raw.user?.username,
      date: raw.created_at,
      content: body.content,
      replies: Array.isArray(raw.children) ? raw.children.flatMap(parseComment) : [],
    }];
  }
  const comments = a.id && a.comments_count
    ? await ctx.json<CommentResponse[]>(`https://dev.to/api/comments?a_id=${a.id}`).catch(() => undefined)
    : undefined;
  const discussion = Array.isArray(comments) ? comments.flatMap(parseComment) : undefined;
  const username = a.user?.username ?? path.split("/")[0]!;
  const authorName = a.user?.name ?? username;
  const meta: Meta = {
    content: rich.content,
    cover,
    discussion,
    user: username,
    avatar: a.user?.profile_image_90,
    description: a.description,
    tags: a.tags ?? [],
    reactions: a.public_reactions_count,
    comments: a.comments_count,
    minutes: a.reading_time_minutes,
  };
  return {
    externalId: path,
    url,
    title: a.title,
    author: authorName,
    creator: {
      name: authorName,
      handle: username,
      url: `https://dev.to/${encodeURIComponent(username)}`,
      avatar: a.user?.profile_image_90,
    },
    site: { name: "DEV" },
    createdAt: a.published_at,
    text: [rich.text || a.description, ...commentText].filter(Boolean).join("\n\n"),
    attachments: [...attachments.values()],
    meta,
  };
}

function toCommentNode(c: Comment, attachments: Attachment[]): CommentNode {
  return {
    id: c.id,
    author: c.author ?? c.user ?? "Anonymous",
    authorUrl: c.user ? `https://dev.to/${encodeURIComponent(c.user)}` : undefined,
    time: c.date,
    html: c.content ? rewriteMedia(c.content, attachments) : undefined,
    replies: c.replies.length ? c.replies.map((r) => toCommentNode(r, attachments)) : undefined,
  };
}

export default definePlugin<Meta>({
  id: "devto",
  name: "DEV",
  site: "https://dev.to",
  match(url) {
    const path = parsePath(url);
    return path ? { externalId: path, url: `https://dev.to/${path}` } : undefined;
  },
  async read(url, ctx) {
    const path = parsePath(url);
    if (!path) return;
    try {
      return await readArticle(path, ctx);
    } catch {
      const page = await ctx.page();
      const user = path.split("/")[0]!;
      const meta: Meta = { user, description: page.description, tags: [], body: [] };
      return {
        externalId: path,
        url: `https://dev.to/${path}`,
        title: page.title,
        author: page.author,
        creator: page.author ? { name: page.author, handle: user, url: `https://dev.to/${encodeURIComponent(user)}` } : undefined,
        site: { name: "DEV" },
        createdAt: page.publishedAt,
        text: page.description ?? "",
        attachments: page.image ? [{ type: "image", url: page.image }] : [],
        meta,
      };
    }
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const tags = m.tags ?? [];
    const cover = b.attachments.find((a) => (m.content ? a.url === m.cover : a.type === "image"));
    const authorName = b.creator?.name ?? b.author ?? m.user;
    const legacyBlocks: Block[] = view === "detail" && !m.content && m.body?.length
      ? m.body.map((x): Block =>
          x.tag === "pre"
            ? { kind: "code", code: x.text }
            : x.tag === "h"
              ? { kind: "text", content: [{ text: x.text, bold: true }] }
              : { kind: "text", content: x.text },
        )
      : [];
    const metrics: MetricItem[] = [
      ...(m.reactions != null ? [{ icon: "heart" as const, value: m.reactions, label: "reactions" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "comments" }] : []),
      ...(m.minutes != null ? [{ icon: "clock" as const, value: `${m.minutes} min`, label: "minute read" }] : []),
    ];
    return {
      blocks: blocks(
        cover && {
          kind: "media",
          items: [{ type: "image", src: mediaSrc(cover), width: cover.width ?? 1000, height: cover.height ?? 420 }],
        },
        (authorName || b.createdAt) && {
          kind: "header",
          author: authorName
            ? {
                name: authorName,
                handle: m.user,
                url: view === "detail" && m.user ? `https://dev.to/${encodeURIComponent(m.user)}` : undefined,
                avatar: b.creator?.avatar ?? m.avatar,
              }
            : undefined,
          site: !authorName ? { name: "DEV" } : undefined,
          time: b.createdAt,
        },
        b.title && { kind: "title", text: b.title, url: b.url },
        tags.length > 0 && { kind: "chips", items: tags.map((t) => ({ label: `#${t}` })), singleLine: view === "card" },
        view === "detail" && m.content
          ? { kind: "article", html: rewriteMedia(m.content, b.attachments) }
          : legacyBlocks.length === 0 && m.description
            ? { kind: "text", content: m.description, clamp: view === "card" ? 3 : undefined }
            : undefined,
        ...legacyBlocks,
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && m.discussion && m.discussion.length > 0 && {
          kind: "comments",
          title: "Discussion",
          items: m.discussion.map((c) => toCommentNode(c, b.attachments)),
        },
      ),
    };
  },
});
