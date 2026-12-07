import { html, Html, mediaSrc, type Attachment, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

/** The post body rebuilt as a tree of known tags; only these are ever rendered. */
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
  body: Node[];
};
type Raw = Record<string, any>;

const TAGS = new Set("p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code a em strong b i s del sup sub br hr img figure figcaption".split(" "));
const VOID = new Set(["br", "hr", "img", "source", "input", "wbr"]);
// Substack's chrome inside a post: subscribe boxes and buttons, the image toolbar, embedded post cards.
const CHROME = /\b(subscription-widget|subscribe-widget|button-wrapper|image-link-expand|embedded-post|captioned-button)/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x?)?(\w+);/g, (m, num: string | undefined, v: string) => (num ? String.fromCodePoint(parseInt(v, num === "#x" ? 16 : 10)) : ENTITIES[v] ?? m));
const attr = (attrs: string, name: string) => decode(attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "");
const web = (href: string, base: string) => {
  const url = URL.parse(href, base);
  return url && /^https?:$/.test(url.protocol) ? url.href : undefined;
};

/** Unknown tags (div, picture) vanish and their text stays; Substack's chrome goes whole; a close tag shuts everything opened inside it. */
function parse(body: string, base: string): Node[] {
  const root = { tag: "", kids: [] as Node[] };
  const open = [root];
  let skip = 0; // depth inside a chrome element
  for (const [, text, close, name = "", attrs = ""] of body.matchAll(/([^<]+)|<(\/?)([a-zA-Z][\w-]*)?([^>]*)>/g)) {
    const tag = name.toLowerCase();
    const opens = !text && tag && !close && !VOID.has(tag) && !attrs.endsWith("/");
    if (skip) {
      skip += opens ? 1 : close && tag ? -1 : 0;
      continue;
    }
    if (text) open.at(-1)!.kids.push(decode(text));
    if (opens && CHROME.test(attr(attrs, "class"))) skip = 1;
    if (text || skip || !TAGS.has(tag)) continue;
    if (close) {
      const i = open.findLastIndex((n) => n.tag === tag);
      if (i > 0) open.length = i;
      continue;
    }
    const node = { tag, kids: [] as Node[], href: tag === "a" ? web(attr(attrs, "href"), base) : undefined,
      src: tag === "img" ? web(attr(attrs, "src"), base) : undefined, alt: tag === "img" ? attr(attrs, "alt") : undefined };
    open.at(-1)!.kids.push(node);
    if (opens) open.push(node);
  }
  return root.kids;
}
const BLOCK = /^(p|h\d|li|blockquote|pre|figcaption)$/;
const plain = (nodes: Node[]): string =>
  nodes.map((n) => (typeof n === "string" ? n : BLOCK.test(n.tag) ? `${plain(n.kids).trim()}\n\n` : plain(n.kids))).join("");
const images = (nodes: Node[]): string[] => nodes.flatMap((n) => (typeof n === "string" ? [] : n.tag === "img" && n.src ? [n.src] : images(n.kids)));
const node = (n: Node): Html | string | undefined =>
  typeof n === "string" ? n
  : n.tag === "a" && n.href ? html`<a href="${n.href}" rel="noreferrer">${n.kids.map(node)}</a>`
  : n.tag === "a" ? html`${n.kids.map(node)}`
  : n.tag === "img" ? n.src && html`<img src="${n.src}" alt="${n.alt}" loading="lazy" />`
  : VOID.has(n.tag) ? new Html(`<${n.tag} />`)
  : html`${new Html(`<${n.tag}>`)}${n.kids.map(node)}${new Html(`</${n.tag}>`)}`;

/** The API request for a post link: /p/<slug> on any host, open.substack.com/pub/<name>/p/<slug>, and substack.com's p-<id> links. */
function endpoint(url: URL) {
  const host = url.hostname;
  const id = host.match(/^(www\.)?substack\.com$/) && url.pathname.match(/^\/(?:@[\w.-]+|home\/post)\/p-(\d+)\/?$/)?.[1];
  if (id) return `https://substack.com/api/v1/posts/by-id/${id}`;
  const [, pub, slug] = host === "open.substack.com" ? url.pathname.match(/^\/pub\/([\w-]+)\/p\/([\w-]+)\/?$/) ?? [] : [];
  if (pub) return `https://${pub}.substack.com/api/v1/posts/${slug}`;
  const own = url.pathname.match(/^\/p\/([\w-]+)\/?$/)?.[1];
  if (own) return `${url.origin}/api/v1/posts/${own}`;
}

async function read(api: string, ms: number): Promise<{ post: Raw; publication?: Raw } | undefined> {
  const res = await fetchPublic(api, { headers: { "user-agent": "bookmarkest", accept: "application/json" }, signal: AbortSignal.timeout(ms) }).catch(() => undefined);
  const raw: Raw | undefined = res?.ok ? await res.json().catch(() => undefined) : await res?.body?.cancel();
  const post = raw?.post ?? raw;
  if (typeof post?.title !== "string" || typeof post.post_date !== "string" || typeof post.canonical_url !== "string" || !Array.isArray(post.publishedBylines)) return;
  return { post, publication: raw?.publication };
}

function item(p: Raw, publication: Raw | undefined): Item {
  const url = p.canonical_url as string;
  const by = p.publishedBylines[0];
  const pub = publication ?? by?.publicationUsers?.find((u: Raw) => u.publication_id === p.publication_id)?.publication;
  const body = parse(p.body_html ?? "", url);
  const meta: Meta = {
    publication: { name: pub?.name ?? new URL(url).hostname, url: new URL(url).origin, logo: pub?.logo_url ?? undefined },
    author: by && { name: by.name, avatar: by.photo_url ?? undefined },
    subtitle: /\w/.test(p.subtitle ?? "") ? p.subtitle : undefined, cover: p.cover_image ?? undefined, words: p.wordcount ?? undefined,
    likes: p.reaction_count ?? undefined, comments: p.comment_count ?? undefined,
    paid: p.audience === "only_paid" || p.audience === "founding", body,
  };
  const attachments: Attachment[] = [meta.cover, ...images(body)].filter((src) => src).map((src) => ({ type: "image" as const, url: src! }));
  const text = [meta.subtitle, plain(body).trim() || p.truncated_body_text].filter(Boolean).join("\n\n");
  return { externalId: url, url, title: p.title, author: by?.name, createdAt: p.post_date, text, attachments, meta };
}

function fallback(url: URL, page: LinkMeta): Item {
  const meta: Meta = { publication: { name: page.siteName, url: url.origin }, author: page.author ? { name: page.author } : undefined,
    subtitle: page.description, cover: page.image, paid: false, body: [] };
  return { externalId: page.url, url: page.url, title: page.title, author: page.author, createdAt: page.publishedAt, text: page.description ?? "",
    attachments: page.image ? [{ type: "image", url: page.image }] : [], meta };
}

const ICONS = {
  likes: ["M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  time: ["M12 6v6l4 2", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"],
  paid: ["M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2", "M7 11V7a5 5 0 0 1 10 0v4"],
};
const icon = (name: keyof typeof ICONS, label: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${label}">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const count = (name: "likes" | "comments", n?: number) =>
  n != null && html`<span title="${full.format(n)} ${name}">${icon(name, name)}<b>${n ? compact.format(n) : ""}</b></span>`;

export default {
  id: "substack",
  name: "Substack",
  site: "https://substack.com",
  // Publications live on custom domains too: a custom domain is asked only when the page's images come from Substack's CDN,
  // or, when the page was not read, blind with a short timeout; the API's post shape confirms it or the link passes to Links.
  async fromUrl(url, page) {
    const api = endpoint(url);
    if (!api) return;
    const sure = /(^|\.)substack\.com$/.test(url.hostname) || /substackcdn\.com|substack-post-media/.test(`${page.image} ${page.favicon}`);
    if (!sure && (page.image || page.favicon)) return;
    const got = await read(api, sure ? 8000 : 4000);
    return got ? item(got.post, got.publication) : sure ? fallback(url, page) : undefined;
  },
  css: `
.substack-post > * + * { margin-top: 10px; }
.substack-head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; white-space: nowrap; }
.substack-head > * { overflow: hidden; text-overflow: ellipsis; }
.substack-head > b { flex: none; max-width: 50%; font-weight: 500; }
.plugin-body .substack-head .meta { font-size: 13px; }
.plugin-body a.substack-pub { color: var(--muted-foreground); }
.plugin-body .substack-head .avatar { width: 20px; height: 20px; }
.plugin-body .substack-head .icon { flex: none; width: 14px; height: 14px; color: var(--brand); }
.substack-lede { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: start; }
.substack-lede > div > * + * { margin-top: 4px; }
.plugin-body .substack-title { font-size: 17px; font-weight: 650; line-height: 1.3; }
.plugin-body[data-view="detail"] .substack-title { font-size: 26px; line-height: 1.2; }
.plugin-body .substack-title a { color: inherit; }
.substack-sub { color: var(--muted-foreground); }
.plugin-body[data-view="detail"] .substack-sub { font-size: 18px; }
.plugin-body[data-view="card"] :is(.substack-title, .substack-sub) { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.plugin-body[data-view="card"] .substack-title { -webkit-line-clamp: 2; }
.plugin-body[data-view="card"] img.substack-cover { width: 112px; aspect-ratio: 4 / 3; }
.plugin-body[data-view="detail"] img.substack-cover { aspect-ratio: 16 / 9; }
.substack-body { max-width: 68ch; }
.substack-body > * + *, .substack-body li > * + *, .substack-body blockquote > * + * { margin-top: 1em; }
.plugin-body .substack-body :is(h1, h2) { margin-top: 1.5em; font-size: 1.375em; }
.plugin-body .substack-body :is(h3, h4, h5, h6) { margin-top: 1.25em; font-size: 1.125em; }
.plugin-body .substack-body pre { max-height: 560px; overflow: auto; white-space: pre; }
.plugin-body .substack-body img { width: auto; max-width: 100%; margin: 0 auto; }
.substack-body figcaption { margin-top: 6px; color: var(--muted-foreground); font-size: 14px; text-align: center; }
.plugin-body .metrics .substack-time b { font-weight: 400; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const cover = m.cover && b.attachments.find((a) => a.url === m.cover);
    const coverImg = cover && html`<img class="substack-cover" src="${mediaSrc(cover)}" alt="" width="1456" height="816" loading="lazy" />`;
    const title = html`<h3 class="substack-title" dir="auto">${view === "detail" ? html`<a href="${b.url}">${b.title}</a>` : b.title}</h3>`;
    const lede = view === "card" ? m.subtitle ?? plain(m.body).trim() : m.subtitle;
    const sub = lede && html`<p class="substack-sub" dir="auto">${lede}</p>`;
    const minutes = m.words && Math.max(1, Math.round(m.words / 238));
    return html`<article class="substack-post">
      <header class="substack-head">
        ${m.author?.avatar && html`<img class="avatar" src="${m.author.avatar}" alt="" width="20" height="20" loading="lazy" />`}
        ${m.author && html`<b>${m.author.name}</b>`}<a class="meta substack-pub" href="${m.publication.url}">${m.publication.name}</a>
        ${b.createdAt && html`<time class="meta" datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}
        ${m.paid && icon("paid", "Paid subscribers")}
      </header>
      ${view === "card" ? html`<div class="substack-lede"><div>${title}${sub}</div>${coverImg}</div>` : html`${title}${sub}${coverImg}`}
      ${view === "detail" && m.body.length > 0 && html`<div class="substack-body" dir="auto">${m.body.map(node)}</div>`}
      <footer class="metrics">${count("likes", m.likes)}${count("comments", m.comments)}${minutes && html`<span class="substack-time" title="${full.format(m.words!)} words">${icon("time", "Reading time")}<b>${minutes} min</b></span>`}</footer>
    </article>`;
  },
} satisfies Plugin;
