import { z } from "zod";
import {
  blocks,
  decodeHtml,
  definePlugin,
  formatFull,
  html,
  Html,
  mediaSrc,
  type Attachment,
  type Block,
  type CommentNode,
  type MetricItem,
  type PublicContext,
  type View,
} from "bookmarkio";

/** A post body as SE's whitelisted HTML, rebuilt as a tree of known tags; only these are ever rendered. */
type Node = string | { tag: string; kids: Node[]; href?: string; src?: string; alt?: string };
type Post = { id?: number; body: Node[]; score?: number; author?: string; avatar?: string; createdAt?: string; accepted?: boolean };
export type Meta = {
  site: string;
  question: Post & { title: string; tags: string[]; answers?: number; views?: number; accepted?: boolean };
  answers: Post[]; // the accepted one first, then by votes
  focus?: number; // the linked answer
};

const TAGS = new Set("p pre code a em strong b i s del ul ol li blockquote h1 h2 h3 h4 h5 h6 hr br kbd sub sup table thead tbody tr th td img".split(" "));
const VOID = new Set(["br", "hr", "img"]);
const attr = (attrs: string, name: string) => decodeHtml(attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "");
const web = (href: string, base: string) => {
  const url = URL.parse(href, base);
  return url && /^https?:$/.test(url.protocol) ? url.href : undefined;
};

/** Unknown tags (div, span) vanish and their text stays; a close tag shuts everything opened inside it. */
function parse(body: string, base: string): Node[] {
  const root = { tag: "", kids: [] as Node[] };
  const open = [root];
  for (const [, text, close, name = "", attrs = ""] of body.matchAll(/([^<]+)|<(\/?)([a-zA-Z][\w-]*)?([^>]*)>/g)) {
    if (text) open.at(-1)!.kids.push(decodeHtml(text));
    const tag = name.toLowerCase();
    if (text || !TAGS.has(tag)) continue;
    if (close) {
      const i = open.findLastIndex((n) => n.tag === tag);
      if (i > 0) open.length = i;
      continue;
    }
    const node = {
      tag,
      kids: [] as Node[],
      href: tag === "a" ? web(attr(attrs, "href"), base) : undefined,
      src: tag === "img" ? web(attr(attrs, "src"), base) : undefined,
      alt: tag === "img" ? attr(attrs, "alt") || undefined : undefined,
    };
    open.at(-1)!.kids.push(node);
    if (!VOID.has(tag)) open.push(node);
  }
  return root.kids;
}

const plain = (nodes: Node[]): string => nodes.map((n) => (typeof n === "string" ? n : plain(n.kids ?? []))).join("");
const images = (nodes: Node[]): { url: string; alt?: string }[] =>
  nodes.flatMap((n) => (typeof n === "string" ? [] : n.tag === "img" && n.src ? [{ url: n.src, alt: n.alt }] : images(n.kids)));

function renderNode(n: Node, sources: ReadonlyMap<string, string>): Html | string | undefined {
  if (typeof n === "string") return n;
  const children = (n.kids ?? []).map((child) => renderNode(child, sources));
  if (!TAGS.has(n.tag)) return html`${children}`;
  if (n.tag === "a" && n.href) return html`<a href="${n.href}" rel="noreferrer">${children}</a>`;
  if (n.tag === "img") return n.src && html`<img src="${sources.get(n.src) ?? n.src}" alt="${n.alt ?? ""}" loading="lazy" />`;
  if (VOID.has(n.tag)) return new Html(`<${n.tag} />`);
  return html`${new Html(`<${n.tag}>`)}${children}${new Html(`</${n.tag}>`)}`;
}

const renderNodesHtml = (nodes: Node[], sources: ReadonlyMap<string, string>) =>
  String(html`${nodes.map((n) => renderNode(n, sources))}`);

const owner = z.object({ display_name: z.string(), profile_image: z.string().optional() }).optional();
const postSchema = z.object({ body: z.string(), score: z.number(), creation_date: z.number(), owner });
const questionSchema = postSchema.extend({
  title: z.string(),
  tags: z.array(z.string()),
  answer_count: z.number(),
  view_count: z.number(),
  accepted_answer_id: z.number().optional(),
});
const answerSchema = postSchema.extend({ answer_id: z.number(), question_id: z.number(), is_accepted: z.boolean() });

async function getItems<T extends z.ZodType>(ctx: PublicContext, site: string, path: string, shape: T): Promise<z.infer<T>[]> {
  const sep = path.includes("?") ? "&" : "?";
  const data = await ctx.json(
    `https://api.stackexchange.com/2.3/${path}${sep}site=${site}&filter=withbody`,
    z.object({ items: z.array(shape) }),
  );
  return data.items;
}

const toPost = (p: z.infer<typeof postSchema>, origin: string): Post => ({
  body: parse(p.body, origin),
  score: p.score,
  author: p.owner && decodeHtml(p.owner.display_name),
  avatar: p.owner?.profile_image && web(p.owner.profile_image, origin),
  createdAt: new Date(p.creation_date * 1000).toISOString(),
});

const HOST = /^(?:www\.)?((?:[\w-]+\.)?(?:stackoverflow\.com|superuser\.com|serverfault\.com|askubuntu\.com|mathoverflow\.net)|(?!api\.)[\w-]+(?:\.meta)?\.stackexchange\.com)$/;

/** /questions/<id>/…, /q/<id> and /a/<id>; a #<answerId> fragment picks one answer. */
function parseLink(url: URL) {
  const site = url.hostname.match(HOST)?.[1];
  const [, kind, id] = url.pathname.match(/^\/(questions|q|a)\/(\d+)(?:\/|$)/) ?? [];
  if (!site || !id) return;
  const aid = kind === "a" ? Number(id) : Number(url.hash.match(/^#(\d+)$/)?.[1]) || undefined;
  return { site, qid: kind === "a" ? undefined : Number(id), aid };
}

async function readThread(ctx: PublicContext, site: string, qid: number | undefined, aid: number | undefined): Promise<Meta> {
  const origin = `https://${site}`;
  const focal = aid ? (await getItems(ctx, site, `answers/${aid}`, answerSchema))[0] : undefined;
  const id = focal?.question_id ?? qid;
  const [q] = id ? await getItems(ctx, site, `questions/${id}`, questionSchema) : [];
  if (!q || (aid && !focal)) throw new Error("Not found");
  const answers = focal ? [focal] : await getItems(ctx, site, `questions/${id}/answers?sort=votes&pagesize=3`, answerSchema);
  answers.sort((a, b) => Number(b.is_accepted) - Number(a.is_accepted));
  return {
    site,
    focus: aid,
    question: {
      ...toPost(q, origin),
      id,
      title: decodeHtml(q.title),
      tags: q.tags,
      answers: q.answer_count,
      views: q.view_count,
      accepted: !!q.accepted_answer_id,
    },
    answers: answers.map((a) => ({ ...toPost(a, origin), id: a.answer_id, accepted: a.is_accepted })),
  };
}

function headerBlock(p: Post, site?: string, badge?: string): Block {
  return {
    kind: "header",
    author: p.author ? { name: p.author, avatar: p.avatar } : undefined,
    site: !p.author && site ? { name: site } : undefined,
    subtitle: p.author ? site : undefined,
    badge,
    time: p.createdAt,
  };
}

function voteMetrics(p: Post): Block | undefined {
  const items: MetricItem[] = [
    ...(p.score != null ? [{ icon: "upvote" as const, value: p.score, label: "votes" }] : []),
    ...(p.accepted ? [{ icon: "check" as const, label: "Accepted", tone: "green" as const }] : []),
  ];
  return items.length ? { kind: "metrics", items } : undefined;
}

export default definePlugin<Meta>({
  id: "stackexchange",
  name: "Stack Overflow",
  site: "https://stackoverflow.com",
  match(url) {
    const l = parseLink(url);
    if (!l) return;
    const externalId = l.aid ? `${l.site}/a/${l.aid}` : `${l.site}/q/${l.qid}`;
    return { externalId, url: `https://${externalId}` };
  },
  async read(url, ctx) {
    const l = parseLink(url);
    if (!l) return;
    const externalId = l.aid ? `${l.site}/a/${l.aid}` : `${l.site}/q/${l.qid}`;
    const canonical = `https://${externalId}`;
    try {
      const m = await readThread(ctx, l.site, l.qid, l.aid);
      const focal = m.answers.find((a) => a.id === l.aid) ?? m.question;
      const posts = [m.question, ...m.answers];
      const byUrl = new Map<string, Attachment>();
      for (const p of posts) {
        for (const img of images(p.body)) {
          if (!byUrl.has(img.url)) byUrl.set(img.url, { type: "image", url: img.url, alt: img.alt });
        }
      }
      return {
        externalId,
        url: canonical,
        title: m.question.title,
        author: focal.author,
        creator: focal.author ? { name: focal.author, avatar: focal.avatar } : undefined,
        site: { name: l.site },
        createdAt: focal.createdAt,
        text: posts.map((p) => plain(p.body).trim()).join("\n\n"),
        attachments: [...byUrl.values()],
        meta: m,
      };
    } catch {
      const page = await ctx.page();
      const meta: Meta = {
        site: l.site,
        focus: l.aid,
        answers: [],
        question: { title: page.title, body: page.description ? [page.description] : [], tags: [] },
      };
      return {
        externalId,
        url: canonical,
        title: page.title,
        text: page.description ?? "",
        author: page.author,
        creator: page.author ? { name: page.author } : undefined,
        site: { name: l.site },
        attachments: [],
        meta,
      };
    }
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const site = m.site ?? b.site?.name ?? URL.parse(b.url)?.hostname ?? "stackoverflow.com";
    const q = m.question ?? { title: b.title ?? b.url, body: b.text ? [b.text] : [], tags: [] };
    const answers = m.answers ?? [];
    const sources = new Map(b.attachments.map((a) => [a.url, mediaSrc(a)]));
    const focal = answers.find((a) => a.id === m.focus);
    const qUrl = q.id ? `https://${site}/q/${q.id}` : b.url;

    if (focal && view === "card") {
      const excerpt = plain(focal.body).trim();
      return {
        blocks: blocks(
          headerBlock(focal, site, focal.accepted ? "Accepted" : undefined),
          { kind: "context", icon: "reply-arrow", text: q.title },
          excerpt && { kind: "text", content: excerpt, clamp: 3 },
          voteMetrics(focal),
        ),
      };
    }

    if (focal) {
      return {
        blocks: blocks(
          {
            kind: "quote",
            view: {
              blocks: blocks(
                headerBlock(q, site),
                { kind: "title", text: q.title, url: qUrl },
                q.tags.length > 0 && { kind: "chips", items: q.tags.map((label) => ({ label })) },
                { kind: "article", html: renderNodesHtml(q.body, sources) },
              ),
            },
          },
          headerBlock(focal, undefined, focal.accepted ? "Accepted" : undefined),
          { kind: "article", html: renderNodesHtml(focal.body, sources) },
          voteMetrics(focal),
        ),
      };
    }

    const qMetrics: MetricItem[] = [
      ...(q.score != null ? [{ icon: "upvote" as const, value: q.score, label: "votes" }] : []),
      ...(q.answers != null ? [{
        icon: (q.accepted ? "check" : "reply") as "check" | "reply",
        value: q.answers,
        label: "answers",
        tone: q.accepted ? ("green" as const) : undefined,
      }] : []),
      ...(q.views != null ? [{ icon: "eye" as const, value: q.views, label: "views" }] : []),
    ];

    const answerNodes: CommentNode[] = answers.map((a) => ({
      id: a.id != null ? String(a.id) : undefined,
      author: a.author ?? "Anonymous",
      avatar: a.avatar,
      time: a.createdAt,
      badge: a.accepted ? "Accepted" : undefined,
      score: a.score != null ? `${formatFull(a.score)} votes` : undefined,
      html: renderNodesHtml(a.body, sources),
    }));

    const excerpt = plain(q.body).trim();
    return {
      blocks: blocks(
        headerBlock(q, site),
        { kind: "title", text: q.title, url: qUrl },
        view === "card"
          ? excerpt && { kind: "text", content: excerpt, clamp: 3 }
          : { kind: "article", html: renderNodesHtml(q.body, sources) },
        q.tags.length > 0 && { kind: "chips", items: q.tags.map((label) => ({ label })), singleLine: view === "card" },
        qMetrics.length > 0 && { kind: "metrics", items: qMetrics },
        view === "detail" && answerNodes.length > 0 && { kind: "comments", title: "Answers", items: answerNodes },
      ),
    };
  },
});
