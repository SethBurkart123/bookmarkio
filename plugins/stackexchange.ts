import { z } from "zod";
import { html, Html, mediaSrc, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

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
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x?)?(\w+);/g, (m, num: string | undefined, v: string) => (num ? String.fromCodePoint(parseInt(v, num === "#x" ? 16 : 10)) : ENTITIES[v] ?? m));
const attr = (attrs: string, name: string) => decode(attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "");
const web = (href: string, base: string) => {
  const url = URL.parse(href, base);
  return url && /^https?:$/.test(url.protocol) ? url.href : undefined;
};

/** Unknown tags (div, span) vanish and their text stays; a close tag shuts everything opened inside it. */
function parse(body: string, base: string): Node[] {
  const root = { tag: "", kids: [] as Node[] };
  const open = [root];
  for (const [, text, close, name = "", attrs = ""] of body.matchAll(/([^<]+)|<(\/?)([a-zA-Z][\w-]*)?([^>]*)>/g)) {
    if (text) open.at(-1)!.kids.push(decode(text));
    const tag = name.toLowerCase();
    if (text || !TAGS.has(tag)) continue;
    if (close) {
      const i = open.findLastIndex((n) => n.tag === tag);
      if (i > 0) open.length = i;
      continue;
    }
    const node = { tag, kids: [] as Node[], href: tag === "a" ? web(attr(attrs, "href"), base) : undefined,
      src: tag === "img" ? web(attr(attrs, "src"), base) : undefined, alt: tag === "img" ? attr(attrs, "alt") : undefined };
    open.at(-1)!.kids.push(node);
    if (!VOID.has(tag)) open.push(node);
  }
  return root.kids;
}
const plain = (nodes: Node[]): string => nodes.map((n) => (typeof n === "string" ? n : plain(n.kids ?? []))).join("");
const images = (nodes: Node[]): string[] => nodes.flatMap((n) => (typeof n === "string" ? [] : n.tag === "img" && n.src ? [n.src] : images(n.kids)));
function node(n: Node, sources: ReadonlyMap<string, string>): Html | string | undefined {
  if (typeof n === "string") return n;
  const children = (n.kids ?? []).map((child) => node(child, sources));
  if (!TAGS.has(n.tag)) return html`${children}`;
  if (n.tag === "a" && n.href) return html`<a href="${n.href}" rel="noreferrer">${children}</a>`;
  if (n.tag === "img") return n.src && html`<img src="${sources.get(n.src) ?? n.src}" alt="${n.alt}" loading="lazy" />`;
  if (VOID.has(n.tag)) return new Html(`<${n.tag} />`);
  return html`${new Html(`<${n.tag}>`)}${children}${new Html(`</${n.tag}>`)}`;
}

const owner = z.object({ display_name: z.string(), profile_image: z.string().optional() }).optional();
const post = z.object({ body: z.string(), score: z.number(), creation_date: z.number(), owner });
const question = post.extend({ title: z.string(), tags: z.array(z.string()), answer_count: z.number(), view_count: z.number(), accepted_answer_id: z.number().optional() });
const answer = post.extend({ answer_id: z.number(), question_id: z.number(), is_accepted: z.boolean() });

async function get<T extends z.ZodType>(site: string, path: string, shape: T): Promise<z.infer<T>[]> {
  const res = await fetchPublic(`https://api.stackexchange.com/2.3/${path}${path.includes("?") ? "&" : "?"}site=${site}&filter=withbody`, {
    headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Stack Exchange answered ${res.status}`); // 400 throttle_violation when the daily quota is spent
  return z.object({ items: z.array(shape) }).parse(await res.json()).items;
}

const toPost = (p: z.infer<typeof post>, origin: string): Post => ({
  body: parse(p.body, origin), score: p.score, author: p.owner && decode(p.owner.display_name),
  avatar: p.owner?.profile_image && web(p.owner.profile_image, origin), createdAt: new Date(p.creation_date * 1000).toISOString(),
});

const HOST = /^(?:www\.)?((?:[\w-]+\.)?(?:stackoverflow\.com|superuser\.com|serverfault\.com|askubuntu\.com|mathoverflow\.net)|(?!api\.)[\w-]+(?:\.meta)?\.stackexchange\.com)$/;

/** /questions/<id>/…, /q/<id> and /a/<id>; a #<answerId> fragment picks one answer. */
function link(url: URL) {
  const site = url.hostname.match(HOST)?.[1];
  const [, kind, id] = url.pathname.match(/^\/(questions|q|a)\/(\d+)(?:\/|$)/) ?? [];
  if (!site || !id) return;
  const aid = kind === "a" ? Number(id) : Number(url.hash.match(/^#(\d+)$/)?.[1]) || undefined;
  return { site, qid: kind === "a" ? undefined : Number(id), aid };
}

async function read(site: string, qid: number | undefined, aid: number | undefined): Promise<Meta> {
  const origin = `https://${site}`;
  const focal = aid ? (await get(site, `answers/${aid}`, answer))[0] : undefined;
  const id = focal?.question_id ?? qid;
  const [q] = id ? await get(site, `questions/${id}`, question) : [];
  if (!q || (aid && !focal)) throw new Error("Not found");
  const answers = focal ? [focal] : await get(site, `questions/${id}/answers?sort=votes&pagesize=3`, answer);
  answers.sort((a, b) => Number(b.is_accepted) - Number(a.is_accepted));
  return {
    site, focus: aid,
    question: { ...toPost(q, origin), id, title: decode(q.title), tags: q.tags, answers: q.answer_count, views: q.view_count, accepted: !!q.accepted_answer_id },
    answers: answers.map((a) => ({ ...toPost(a, origin), id: a.answer_id, accepted: a.is_accepted })),
  };
}

const ICONS = {
  score: ["M9 18v-6H5l7-7 7 7h-4v6H9z"],
  answers: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
  accepted: ["M20 6 9 17l-5-5"],
  views: ["M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0"],
  reply: ["m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const count = (name: keyof typeof ICONS, n: number | undefined, label: string, on = false) =>
  n != null && html`<span ${on && html`class="se-on"`} title="${full.format(n)} ${label}">${icon(name, label)}<b>${compact.format(n)}</b></span>`;
const head = (p: Post, site?: string) => html`<header class="se-head">
  ${p.avatar && html`<img class="avatar" src="${p.avatar}" alt="" width="20" height="20" loading="lazy" />`}${p.author && html`<b>${p.author}</b>`}${site && html`<span class="meta">${site}</span>`}${p.createdAt && html`<time class="meta" datetime="${p.createdAt}">${day.format(new Date(p.createdAt))}</time>`}
</header>`;
const body = (p: Post, view: "card" | "detail", sources: ReadonlyMap<string, string>) =>
  view === "card" ? html`<p class="se-excerpt" dir="auto">${plain(p.body)}</p>` : html`<div class="se-body" dir="auto">${p.body.map((n) => node(n, sources))}</div>`;
const tags = (t: string[]) => t.length > 0 && html`<ul class="se-tags">${t.map((tag) => html`<li>${tag}</li>`)}</ul>`;
const votes = (a: Post) =>
  html`<footer class="metrics">${count("score", a.score, "votes")}${a.accepted && html`<span class="se-on">${icon("accepted", "Accepted")}</span>`}</footer>`;
const answerView = (a: Post, sources: ReadonlyMap<string, string>) => html`<section class="se-answer">${head(a)}${body(a, "detail", sources)}${votes(a)}</section>`;

export default {
  id: "stackexchange",
  name: "Stack Overflow",
  site: "https://stackoverflow.com",
  async fromUrl(url, page) {
    const l = link(url);
    if (!l) return;
    const externalId = l.aid ? `${l.site}/a/${l.aid}` : `${l.site}/q/${l.qid}`;
    const canonical = `https://${externalId}`;
    try {
      const m = await read(l.site, l.qid, l.aid);
      const focal = m.answers.find((a) => a.id === l.aid) ?? m.question;
      const posts = [m.question, ...m.answers];
      return {
        externalId, url: canonical, title: m.question.title, author: focal.author, createdAt: focal.createdAt,
        text: posts.map((p) => plain(p.body).trim()).join("\n\n"),
        attachments: Array.from(new Set(posts.flatMap((p) => images(p.body))), (url) => ({ type: "image" as const, url })),
        meta: m,
      } satisfies Item;
    } catch {
      const meta: Meta = { site: l.site, focus: l.aid, answers: [], question: { title: page.title, body: page.description ? [page.description] : [], tags: [] } };
      return { externalId, url: canonical, title: page.title, text: page.description ?? "", author: page.author, meta };
    }
  },
  css: `
.se-post > * + * { margin-top: 8px; }
.se-head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; white-space: nowrap; }
.se-head > * { overflow: hidden; text-overflow: ellipsis; }
.se-head > b { font-weight: 500; }
.plugin-body .se-head .meta { font-size: 13px; }
.plugin-body .se-head > .avatar { width: 20px; height: 20px; border-radius: 4px; }
.plugin-body .se-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="card"] .se-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.plugin-body[data-view="detail"] .se-title { font-size: 20px; line-height: 1.3; }
.plugin-body .se-title a { color: inherit; }
.se-excerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.plugin-body .se-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
.plugin-body[data-view="card"] .se-tags { flex-wrap: nowrap; overflow: hidden; }
.se-tags li { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
.se-context { display: flex; gap: 6px; align-items: baseline; min-width: 0; color: var(--muted-foreground); font-size: 13px; }
.plugin-body .se-context .icon { width: 14px; height: 14px; transform: translateY(2px); }
.se-context span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.se-body { min-width: 0; }
.se-body > * + *, .se-body li > * + * { margin-top: 0.75em; }
.plugin-body .se-body pre { max-height: 560px; overflow: auto; white-space: pre; }
.plugin-body .se-body img { width: auto; max-width: 100%; }
.plugin-body .se-body table { display: block; overflow-x: auto; border-collapse: collapse; }
.se-body :is(th, td) { padding: 4px 12px 4px 0; border-bottom: 1px solid var(--border); text-align: left; }
.se-body kbd { padding: 0 4px; border: 1px solid var(--border); border-radius: 4px; font-family: var(--font-mono); font-size: 0.85em; }
.se-question > * + * { margin-top: 8px; }
.se-answers > * + * { margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--border); }
.se-answer > * + * { margin-top: 10px; }
.plugin-body .metrics .se-on { color: var(--tag-green); }
.plugin-body .se-on .icon { stroke-width: 2.5; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const q = m.question;
    const sources = new Map(b.attachments.map((a) => [a.url, mediaSrc(a)]));
    const focal = m.answers.find((a) => a.id === m.focus);
    const title = html`<h3 class="se-title" dir="auto">${view === "detail" ? html`<a href="${q.id ? `https://${m.site}/q/${q.id}` : b.url}">${q.title}</a>` : q.title}</h3>`;
    if (focal && view === "card")
      return html`<article class="se-post">${head(focal, m.site)}<p class="se-context">${icon("reply")}<span dir="auto">${q.title}</span></p>${body(focal, view, sources)}${votes(focal)}</article>`;
    if (focal)
      return html`<article class="se-post"><div class="quote se-question">${head(q, m.site)}${title}${tags(q.tags)}${body(q, view, sources)}</div>${answerView(focal, sources)}</article>`;
    return html`<article class="se-post">
      ${head(q, m.site)}${title}${body(q, view, sources)}${tags(q.tags)}
      <footer class="metrics">${count("score", q.score, "votes")}${count(q.accepted ? "accepted" : "answers", q.answers, "answers", q.accepted)}${count("views", q.views, "views")}</footer>
      ${view === "detail" && m.answers.length > 0 && html`<div class="se-answers">${m.answers.map((a) => answerView(a, sources))}</div>`}
    </article>`;
  },
} satisfies Plugin;
