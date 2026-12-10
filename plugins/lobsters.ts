import {
  blocks,
  definePlugin,
  type CommentNode,
  type Item,
  type MetricItem,
  type PublicContext,
  type View,
} from "bookmarkio";

const origin = "https://lobste.rs";
const story = (id: string) => `${origin}/s/${id}`;
const user = (name: string) => `${origin}/~${encodeURIComponent(name)}`;

type Comment = { id: string; author: string; createdAt: string; score: number; text: string; replies?: Comment[]; reply?: Comment };
export type Meta = {
  link?: string; // the article; absent for a text post
  score?: number;
  comments?: number;
  tags: string[];
  description: string;
  top: Comment[];
};

/** lobste.rs/s/<id>.json */
type Raw = {
  short_id: string;
  created_at: string;
  title: string;
  url: string;
  score: number;
  comment_count: number;
  description_plain: string;
  submitter_user: string;
  tags: string[];
  comments: {
    short_id: string;
    created_at: string;
    score: number;
    comment_plain: string;
    depth: number;
    parent_comment: string | null;
    commenting_user: string;
    is_deleted: boolean;
    is_moderated: boolean;
  }[];
};

function parseId(url: URL): string | undefined {
  return /^(www\.)?lobste\.rs$/.test(url.hostname) ? url.pathname.match(/^\/s\/([a-z0-9]+)(?:\/[^/]*)?\/?$/)?.[1] : undefined;
}

async function readStory(id: string, ctx: PublicContext): Promise<Item<Meta>> {
  const s = await ctx.json<Raw>(`${story(id)}.json`);
  if (s.short_id !== id || !Array.isArray(s.comments)) throw new Error("Unexpected Lobsters story");
  const live = s.comments.filter((c) => !c.is_deleted && !c.is_moderated);
  const toRecord = (c: Raw["comments"][number]): Comment => ({
    id: c.short_id,
    author: c.commenting_user,
    createdAt: c.created_at,
    score: c.score,
    text: c.comment_plain.replace(/\r\n/g, "\n").trim(),
  });
  const byId = new Map(live.map((c) => [c.short_id, toRecord(c)]));
  const top: Comment[] = [];
  for (const c of live) {
    const parent = c.parent_comment && byId.get(c.parent_comment);
    const siblings = parent ? (parent.replies ??= []) : top;
    siblings.push(byId.get(c.short_id)!);
  }
  const meta: Meta = {
    link: /^https?:\/\//i.test(s.url) ? s.url : undefined,
    score: s.score,
    comments: s.comment_count,
    tags: s.tags,
    description: s.description_plain.replace(/\r\n/g, "\n").trim(),
    top,
  };
  return {
    externalId: id,
    url: story(id),
    title: s.title,
    author: s.submitter_user,
    creator: s.submitter_user ? { name: s.submitter_user, url: user(s.submitter_user) } : undefined,
    site: { name: "Lobsters" },
    createdAt: s.created_at,
    attachments: [],
    meta,
    text: [meta.description, ...Array.from(byId.values(), (c) => c.text)].filter(Boolean).join("\n\n"),
  };
}

function toCommentNode(c: Comment): CommentNode {
  const kids = c.replies ?? (c.reply ? [c.reply] : []);
  return {
    id: c.id,
    author: c.author,
    authorUrl: user(c.author),
    time: c.createdAt,
    timeUrl: `${origin}/c/${c.id}`,
    score: c.score,
    text: c.text,
    replies: kids.length ? kids.map(toCommentNode) : undefined,
  };
}

export default definePlugin<Meta>({
  id: "lobsters",
  name: "Lobsters",
  site: "https://lobste.rs",
  match(url) {
    const id = parseId(url);
    return id ? { externalId: id, url: story(id) } : undefined;
  },
  async read(url, ctx) {
    const id = parseId(url);
    if (!id) return;
    try {
      return await readStory(id, ctx);
    } catch {
      const page = await ctx.page();
      const meta: Meta = { tags: [], description: page.description ?? "", top: [] };
      return {
        externalId: id,
        url: story(id),
        title: page.title,
        text: page.description ?? "",
        site: { name: "Lobsters" },
        attachments: [],
        meta,
      };
    }
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const tags = m.tags ?? [];
    const top = m.top ?? [];
    const site = m.link && URL.parse(m.link)?.hostname.replace(/^www\./, "");
    const metrics: MetricItem[] = [
      ...(m.score != null ? [{ icon: "upvote" as const, value: m.score, label: "points" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "comments", url: view === "detail" ? b.url : undefined }] : []),
      ...(b.author ? [{ label: b.author, url: view === "detail" ? user(b.author) : undefined }] : []),
      ...(b.createdAt ? [{ time: b.createdAt }] : []),
    ];
    return {
      blocks: blocks(
        b.title && { kind: "title", text: b.title, url: m.link ?? b.url, suffix: site || undefined, suffixUrl: m.link },
        tags.length > 0 && { kind: "chips", items: tags.map((label) => ({ label })), singleLine: view === "card" },
        m.description && { kind: "text", content: m.description, clamp: view === "card" ? 3 : undefined },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && top.length > 0 && { kind: "comments", items: top.map(toCommentNode) },
      ),
    };
  },
});
