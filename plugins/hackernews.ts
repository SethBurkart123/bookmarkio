import {
  blocks,
  decodeHtml,
  definePlugin,
  type Block,
  type CommentNode,
  type Item,
  type MetricItem,
  type PublicContext,
  type View,
} from "bookmarkio";

const origin = "https://news.ycombinator.com";
const discussion = (id: number | string) => `${origin}/item?id=${id}`;
const user = (name: string) => `${origin}/user?id=${encodeURIComponent(name)}`;

type Comment = { id: number; author: string; createdAt: string; paragraphs: string[]; replies?: Comment[]; reply?: Comment };
export type Meta = {
  type: "story" | "job" | "poll" | "comment";
  link?: string; // the article; absent when the post is its own discussion (Ask HN, a comment)
  points?: number;
  comments?: number;
  paragraphs: string[]; // HN's HTML as plain text; a paragraph with line breaks is a code block
  poll?: { text: string; points: number }[];
  story?: { id: number; title: string }; // a saved comment's story
  top: Comment[];
};

/** Algolia's item: the post with its whole comment tree. */
type Node = {
  id: number;
  type: string;
  author: string | null;
  created_at: string;
  title: string | null;
  url: string | null;
  text: string | null;
  points: number | null;
  story_id: number;
  children: Node[];
  options?: Node[];
};

function parseId(url: URL): string | undefined {
  const id = url.hostname === "news.ycombinator.com" && url.pathname === "/item" ? url.searchParams.get("id") : null;
  return id && /^\d+$/.test(id) ? id : undefined;
}

/** HN's small HTML (p, a, i, pre/code) as paragraphs of text; a link becomes its full address, which HN truncates in its anchor text. */
const paragraphs = (source: string | null) =>
  (source ?? "").split(/<p>|(?=<pre>)|<\/pre>/i).map((part) => {
    const text = decodeHtml(part.replace(/<a\s[^>]*?href="([^"]*)"[^>]*>.*?<\/a>/gis, "$1").replace(/<[^>]*>/g, ""));
    return /^<pre>/i.test(part) ? text.replace(/^\n+|\s+$/g, "") : text.replace(/\s+/g, " ").trim();
  }).filter(Boolean);

const live = (n: Node) => !!n.author && !!n.text;
const toCommentRecord = (n: Node): Comment => ({
  id: n.id,
  author: n.author!,
  createdAt: n.created_at,
  paragraphs: paragraphs(n.text),
});

async function readItem(id: string, ctx: PublicContext): Promise<Item<Meta>> {
  const n = await ctx.json<Node>(`https://hn.algolia.com/api/v1/items/${id}`);
  if (String(n.id) !== id || !Array.isArray(n.children)) throw new Error("Unexpected Hacker News item");
  const isComment = n.type === "comment";
  // Firebase has the story's title for a comment, and for a story its comment count and comments in HN's ranked order.
  const story = await ctx.json<{ title?: string; descendants?: number; kids?: number[] }>(
    `https://hacker-news.firebaseio.com/v0/item/${isComment ? n.story_id : id}.json`,
  ).catch(() => undefined);
  const rank: number[] = isComment ? [] : story?.kids ?? [];
  const order = new Map(rank.map((kidId, i) => [kidId, i]));
  const bodies: string[] = [];
  function branch(node: Node): Comment[] {
    const c = live(node) ? toCommentRecord(node) : undefined;
    if (c) bodies.push(...c.paragraphs);
    const replies = (node.children ?? []).flatMap(branch);
    return c ? [{ ...c, replies }] : replies;
  }
  const top = n.children.sort((a, b) => (order.get(a.id) ?? rank.length) - (order.get(b.id) ?? rank.length)).flatMap(branch);
  const meta: Meta = {
    type: isComment ? "comment" : n.type === "job" || n.type === "poll" ? n.type : "story",
    link: n.url && /^https?:\/\//i.test(n.url) ? n.url : undefined,
    points: n.points ?? undefined,
    comments: isComment ? undefined : story?.descendants,
    paragraphs: paragraphs(n.text),
    poll: n.options?.length ? n.options.map((o) => ({ text: paragraphs(o.text).join(" "), points: o.points ?? 0 })) : undefined,
    story: isComment && story?.title ? { id: n.story_id, title: story.title } : undefined,
    top,
  };
  return {
    externalId: id,
    url: discussion(id),
    title: (isComment ? meta.story?.title : n.title) ?? undefined,
    author: n.author ?? undefined,
    creator: n.author ? { name: n.author, url: user(n.author) } : undefined,
    site: { name: "Hacker News" },
    createdAt: n.created_at,
    attachments: [],
    meta,
    text: [...meta.paragraphs, ...(meta.poll ?? []).map((o) => o.text), ...bodies].join("\n\n"),
  };
}

function paragraphBlocks(items: string[], clamp?: number): Block[] {
  if (!items.length) return [];
  if (clamp) return [{ kind: "text", content: items.join("\n\n"), clamp }];
  return items.map((p): Block => (p.includes("\n") ? { kind: "code", code: p } : { kind: "text", content: p }));
}

function toCommentNode(c: Comment): CommentNode {
  const kids = c.replies ?? (c.reply ? [c.reply] : []);
  const onlyPlain = c.paragraphs.length === 1 && !c.paragraphs[0]!.includes("\n");
  return {
    id: String(c.id),
    author: c.author,
    authorUrl: user(c.author),
    time: c.createdAt,
    timeUrl: discussion(c.id),
    text: onlyPlain ? c.paragraphs[0] : undefined,
    blocks: onlyPlain ? undefined : paragraphBlocks(c.paragraphs),
    replies: kids.length ? kids.map(toCommentNode) : undefined,
  };
}

export default definePlugin<Meta>({
  id: "hackernews",
  name: "Hacker News",
  site: "https://news.ycombinator.com",
  match(url) {
    const id = parseId(url);
    return id ? { externalId: id, url: discussion(id) } : undefined;
  },
  async read(url, ctx) {
    const id = parseId(url);
    if (!id) return;
    try {
      return await readItem(id, ctx);
    } catch {
      const page = await ctx.page();
      const meta: Meta = { type: "story", paragraphs: page.description ? [page.description] : [], top: [] };
      return {
        externalId: id,
        url: discussion(id),
        title: page.title,
        text: page.description ?? "",
        site: { name: "Hacker News" },
        attachments: [],
        meta,
      };
    }
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const site = m.link && URL.parse(m.link)?.hostname.replace(/^www\./, "");
    const body = m.paragraphs ?? [];
    const top = m.top ?? [];
    const metrics: MetricItem[] = [
      ...(m.points != null ? [{ icon: "upvote" as const, value: m.points, label: "points" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "comments", url: view === "detail" ? b.url : undefined }] : []),
      ...(b.author ? [{ label: b.author, url: view === "detail" ? user(b.author) : undefined }] : []),
      ...(b.createdAt ? [{ time: b.createdAt }] : []),
    ];
    return {
      blocks: blocks(
        m.type === "comment"
          ? m.story && { kind: "context", icon: "reply-arrow", text: m.story.title, url: view === "detail" ? discussion(m.story.id) : undefined }
          : b.title && { kind: "title", text: b.title, url: m.link ?? b.url, suffix: site || undefined, suffixUrl: m.link },
        ...paragraphBlocks(body, view === "card" ? 3 : undefined),
        view === "detail" && m.poll && m.poll.length > 0 && {
          kind: "poll",
          options: m.poll.map((o) => ({ label: o.text, votes: o.points })),
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && top.length > 0 && { kind: "comments", items: top.map(toCommentNode) },
      ),
    };
  },
});
