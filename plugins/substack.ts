import {
  blocks,
  decodeHtml,
  definePlugin,
  formatFull,
  html,
  Html,
  mediaSrc,
  type Attachment,
  type Item,
  type MetricItem,
  type PublicContext,
  type View,
} from "bookmarkio";

/** Legacy stored post body rebuilt as a tree of known tags; only these are ever rendered. */
type Node = string | { tag: string; kids: Node[]; href?: string; src?: string; alt?: string };
export type Meta = {
  publication: { name: string; url: string; logo?: string };
  author?: { name: string; avatar?: string };
  subtitle?: string;
  cover?: string; // the attachment's url
  words?: number;
  likes?: number;
  comments?: number;
  paid: boolean;
  body?: Node[];
  content?: string;
};
type Raw = Record<string, any>;

const TAGS = new Set("p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code a em strong b i s del sup sub br hr img figure figcaption".split(" "));
const VOID = new Set(["br", "hr", "img", "source", "input", "wbr"]);
const legacyNode = (n: Node): Html | string | undefined =>
  typeof n === "string" ? n
  : !TAGS.has(n.tag) ? undefined
  : n.tag === "a" && n.href ? html`<a href="${n.href}" rel="noreferrer">${n.kids.map(legacyNode)}</a>`
  : n.tag === "a" ? html`${n.kids.map(legacyNode)}`
  : n.tag === "img" ? n.src && html`<img src="${n.src}" alt="${n.alt}" loading="lazy" />`
  : VOID.has(n.tag) ? new Html(`<${n.tag} />`)
  : html`${new Html(`<${n.tag}>`)}${n.kids.map(legacyNode)}${new Html(`</${n.tag}>`)}`;

function rewriteMedia(content: string, attachments: Attachment[]): string {
  const saved = new Map(attachments.filter((a) => a.path).map((a) => [a.url, mediaSrc(a)]));
  if (!saved.size) return content;
  return content.replace(/\b(src|poster)="([^"]+)"/g, (m, attr: string, url: string) => {
    const local = saved.get(decodeHtml(url));
    return local ? `${attr}="${local}"` : m;
  });
}

/** Known Substack-hosted post endpoints: *.substack.com/p/<slug>, open.substack.com/pub/<name>/p/<slug>, and substack.com's p-<id>. */
function knownEndpoint(url: URL): string | undefined {
  const host = url.hostname;
  if (/^(www\.)?substack\.com$/.test(host)) {
    const id = url.pathname.match(/^\/(?:@[\w.-]+|home\/post)\/p-(\d+)\/?$/)?.[1];
    return id ? `https://substack.com/api/v1/posts/by-id/${id}` : undefined;
  }
  if (host === "open.substack.com") {
    const [, pub, slug] = url.pathname.match(/^\/pub\/([\w-]+)\/p\/([\w-]+)\/?$/) ?? [];
    return pub && slug ? `https://${pub}.substack.com/api/v1/posts/${slug}` : undefined;
  }
  if (host.endsWith(".substack.com")) {
    const slug = url.pathname.match(/^\/p\/([\w-]+)\/?$/)?.[1];
    return slug ? `${url.origin}/api/v1/posts/${slug}` : undefined;
  }
}

async function fetchPost(api: string, ctx: PublicContext, ms: number): Promise<{ post: Raw; publication?: Raw } | undefined> {
  const res = await ctx.fetch(api, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(ms),
  }).catch(() => undefined);
  const raw: Raw | undefined = res?.ok ? await res.json().catch(() => undefined) : await res?.body?.cancel();
  const post = raw?.post ?? raw;
  if (typeof post?.title !== "string" || typeof post.post_date !== "string" || typeof post.canonical_url !== "string" || !Array.isArray(post.publishedBylines)) return;
  return { post, publication: raw?.publication };
}

function toItem(p: Raw, publication: Raw | undefined, ctx: PublicContext): Item<Meta> {
  const url = p.canonical_url as string;
  const by = p.publishedBylines[0];
  const pub = publication ?? by?.publicationUsers?.find((u: Raw) => u.publication_id === p.publication_id)?.publication;
  const rich = ctx.article(p.body_html ?? "", url, {
    html: true,
    skip: ".subscription-widget, .subscribe-widget, .button-wrapper, .image-link-expand, .embedded-post, .captioned-button",
  });
  const pubName = pub?.name ?? new URL(url).hostname;
  const pubLogo = pub?.logo_url ?? undefined;
  const meta: Meta = {
    publication: { name: pubName, url: new URL(url).origin, logo: pubLogo },
    author: by && { name: by.name, avatar: by.photo_url ?? undefined },
    subtitle: /\w/.test(p.subtitle ?? "") ? p.subtitle : undefined,
    cover: p.cover_image ?? undefined,
    words: p.wordcount ?? undefined,
    likes: p.reaction_count ?? undefined,
    comments: p.comment_count ?? undefined,
    paid: p.audience === "only_paid" || p.audience === "founding",
    content: rich.content,
  };
  const cover: Attachment[] = meta.cover ? [{ type: "image", url: meta.cover }] : [];
  const attachments = [...cover, ...rich.attachments.filter((a) => a.url !== meta.cover)];
  const text = [meta.subtitle, rich.text || p.truncated_body_text].filter(Boolean).join("\n\n");
  return {
    externalId: url,
    url,
    title: p.title,
    author: by?.name,
    creator: by ? { name: by.name, avatar: by.photo_url ?? undefined } : undefined,
    site: { name: pubName, icon: pubLogo },
    createdAt: p.post_date,
    text,
    attachments,
    meta,
  };
}

export default definePlugin<Meta>({
  id: "substack",
  name: "Substack",
  site: "https://substack.com",
  match(url) {
    if (!knownEndpoint(url)) return;
    return { externalId: `${url.origin}${url.pathname}`, url: url.href };
  },
  async read(url, ctx) {
    const api = knownEndpoint(url);
    if (!api) return;
    const got = await fetchPost(api, ctx, 8000);
    if (got) return toItem(got.post, got.publication, ctx);
    const page = await ctx.page();
    const meta: Meta = {
      publication: { name: page.siteName, url: url.origin, logo: page.favicon },
      author: page.author ? { name: page.author } : undefined,
      subtitle: page.description,
      cover: page.image,
      paid: false,
      body: [],
    };
    return {
      externalId: page.url,
      url: page.url,
      title: page.title,
      author: page.author,
      creator: page.author ? { name: page.author } : undefined,
      site: { name: page.siteName, icon: page.favicon },
      createdAt: page.publishedAt,
      text: page.description ?? "",
      attachments: page.image ? [{ type: "image", url: page.image }] : [],
      meta,
    };
  },
  // Custom-domain Substack publications use /p/<slug>: check path shape synchronously, then probe the API.
  async probe(url, ctx) {
    if (/(^|\.)substack\.com$/.test(url.hostname)) return;
    const slug = url.pathname.match(/^\/p\/([\w-]+)\/?$/)?.[1];
    if (!slug) return;
    const got = await fetchPost(`${url.origin}/api/v1/posts/${slug}`, ctx, 4000);
    return got ? toItem(got.post, got.publication, ctx) : undefined;
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const pub = m.publication ?? { name: b.site?.name ?? URL.parse(b.url)?.hostname ?? "Substack", url: URL.parse(b.url)?.origin ?? b.url, logo: b.site?.icon };
    const cover = m.cover ? b.attachments.find((a) => a.url === m.cover) : undefined;
    const lede = view === "card" ? m.subtitle ?? b.text : m.subtitle;
    const minutes = m.words ? Math.max(1, Math.round(m.words / 238)) : undefined;
    const detailHtml = view === "detail"
      ? m.content
        ? rewriteMedia(m.content, b.attachments)
        : m.body?.length
          ? String(html`${m.body.map(legacyNode)}`)
          : undefined
      : undefined;
    const metrics: MetricItem[] = [
      ...(m.likes != null ? [{ icon: "heart" as const, value: m.likes, label: "likes" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "comments" }] : []),
      ...(minutes ? [{ icon: "clock" as const, value: `${minutes} min`, label: "reading time", title: `${formatFull(m.words!)} words` }] : []),
    ];
    return {
      blocks: blocks(
        {
          kind: "header",
          author: m.author ? { name: m.author.name, avatar: m.author.avatar } : undefined,
          site: !m.author ? { name: pub.name, icon: pub.logo } : undefined,
          subtitle: m.author ? pub.name : undefined,
          time: b.createdAt,
          badge: m.paid ? "Paid" : undefined,
        },
        b.title && { kind: "title", text: b.title, url: b.url },
        lede && { kind: "text", content: lede, tone: "muted", clamp: view === "card" ? 3 : undefined },
        cover && {
          kind: "media",
          items: [{ type: "image", src: mediaSrc(cover), width: cover.width ?? 1456, height: cover.height ?? 816 }],
        },
        detailHtml && { kind: "article", html: detailHtml },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
