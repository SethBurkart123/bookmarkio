import { html, type Bookmark, type Html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

const origin = "https://news.ycombinator.com";
const discussion = (id: number | string) => `${origin}/item?id=${id}`;
const user = (name: string) => `${origin}/user?id=${encodeURIComponent(name)}`;

type Comment = { id: number; author: string; createdAt: string; paragraphs: string[]; reply?: Comment };
export type Meta = {
  type: "story" | "job" | "poll" | "comment";
  link?: string; // the article; absent when the post is its own discussion (Ask HN, a comment)
  points?: number;
  comments?: number;
  paragraphs: string[]; // HN's HTML as plain text; a paragraph with line breaks is a code block
  poll?: { text: string; points: number }[];
  story?: { id: number; title: string }; // a saved comment's story
  top: Comment[]; // the first 8 top-level comments (HN's ranking), each with its first reply
};

/** Algolia's item: the post with its whole comment tree. */
type Node = {
  id: number; type: string; author: string | null; created_at: string; title: string | null; url: string | null;
  text: string | null; points: number | null; story_id: number; children: Node[]; options?: Node[];
};

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] !== "#" ? named[e.toLowerCase()] ?? m : String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)));

/** HN's small HTML (p, a, i, pre/code) as paragraphs of text; a link becomes its full address, which HN truncates in its anchor text. */
const paragraphs = (source: string | null) => (source ?? "").split(/<p>|(?=<pre>)|<\/pre>/i).map((part) => {
  const text = decode(part.replace(/<a\s[^>]*?href="([^"]*)"[^>]*>.*?<\/a>/gis, "$1").replace(/<[^>]*>/g, ""));
  return /^<pre>/i.test(part) ? text.replace(/^\n+|\s+$/g, "") : text.replace(/\s+/g, " ").trim();
}).filter(Boolean);

async function get(url: string) {
  const res = await fetchPublic(url, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Hacker News returned HTTP ${res.status}`);
  return res.json();
}

const live = (n: Node) => !!n.author && !!n.text;
const comment = (n: Node): Comment => ({ id: n.id, author: n.author!, createdAt: n.created_at, paragraphs: paragraphs(n.text) });

async function read(id: string): Promise<Item> {
  const n = (await get(`https://hn.algolia.com/api/v1/items/${id}`)) as Node;
  if (String(n.id) !== id || !Array.isArray(n.children)) throw new Error("Unexpected Hacker News item");
  const isComment = n.type === "comment";
  // Firebase has the story's title for a comment, and for a story its comment count and comments in HN's ranked order.
  const story = await get(`https://hacker-news.firebaseio.com/v0/item/${isComment ? n.story_id : id}.json`).catch(() => undefined);
  const rank: number[] = isComment ? [] : story?.kids ?? [];
  const at = (c: Node) => (rank.includes(c.id) ? rank.indexOf(c.id) : rank.length);
  const top = n.children.filter(live).sort((a, b) => at(a) - at(b)).slice(0, 8).map((c) => {
    const reply = c.children.find(live);
    return { ...comment(c), reply: reply && comment(reply) };
  });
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
  const replies = top.flatMap((c) => [c, ...(c.reply ? [c.reply] : [])]);
  return {
    externalId: id, url: discussion(id), title: (isComment ? meta.story?.title : n.title) ?? undefined,
    author: n.author ?? undefined, createdAt: n.created_at, attachments: [], meta,
    text: [...meta.paragraphs, ...(meta.poll ?? []).map((o) => o.text), ...replies.flatMap((c) => c.paragraphs)].join("\n\n"),
  };
}

type View = "card" | "detail";

const ICONS = {
  points: ["M9 18v-6H5l7-7 7 7h-4v6H9z"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  reply: ["m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** "5m", "3h", "Mar 3", "Mar 3, 2024"; the full date for the opened post itself. */
function when(iso: string, view: View) {
  const date = new Date(iso);
  const s = (Date.now() - date.getTime()) / 1000;
  const text = view === "detail" || date.getFullYear() !== new Date().getFullYear() ? day.format(date)
    : s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : monthDay.format(date);
  return html`<time datetime="${iso}">${text}</time>`;
}

const prose = (paragraphs: string[]) => paragraphs.length > 0 &&
  html`<div class="hackernews-text" dir="auto">${paragraphs.map((p) => (p.includes("\n") ? html`<pre>${p}</pre>` : html`<p>${p}</p>`))}</div>`;

const thread = (c: Comment): Html => html`<div class="hackernews-comment">
  <p class="meta"><a href="${user(c.author)}">${c.author}</a><a href="${discussion(c.id)}">${when(c.createdAt, "card")}</a></p>
  ${prose(c.paragraphs)}
  ${c.reply && html`<div class="hackernews-reply">${thread(c.reply)}</div>`}
</div>`;

function metrics(b: Bookmark, m: Meta, view: View) {
  const count = (name: keyof typeof ICONS, n: number | undefined, label: string, href?: string) => {
    if (n == null) return;
    const inner = html`${icon(name, label)}<b>${compact.format(n)}</b>`;
    return href ? html`<a href="${href}" title="${full.format(n)} ${label}">${inner}</a>` : html`<span title="${full.format(n)} ${label}">${inner}</span>`;
  };
  return html`<footer class="metrics">
    ${count("points", m.points, "points")}
    ${count("comments", m.comments, "comments", view === "detail" ? b.url : undefined)}
    ${b.author && html`<span>${view === "detail" ? html`<a href="${user(b.author)}">${b.author}</a>` : b.author}</span>`}
    ${b.createdAt && html`<span>${when(b.createdAt, view)}</span>`}
  </footer>`;
}

function heading(b: Bookmark, m: Meta, view: View) {
  if (m.type === "comment")
    return m.story && html`<p class="hackernews-context">${icon("reply")}<span dir="auto">${view === "detail" ? html`<a href="${discussion(m.story.id)}">${m.story.title}</a>` : m.story.title}</span></p>`;
  const site = m.link && URL.parse(m.link)?.hostname.replace(/^www\./, "");
  return html`<h3 class="hackernews-title" dir="auto">${view === "detail" ? html`<a href="${m.link ?? b.url}">${b.title}</a>` : b.title}${site && html` <a class="hackernews-host" href="${m.link}">${site}</a>`}</h3>`;
}

export default {
  id: "hackernews",
  name: "Hacker News",
  site: "https://news.ycombinator.com",
  async fromUrl(url, page) {
    const id = url.hostname === "news.ycombinator.com" && url.pathname === "/item" ? url.searchParams.get("id") : null;
    if (!id || !/^\d+$/.test(id)) return;
    try {
      return await read(id);
    } catch {
      const meta: Meta = { type: "story", paragraphs: page.description ? [page.description] : [], top: [] };
      return { externalId: id, url: discussion(id), title: page.title, text: page.description ?? "", meta };
    }
  },
  css: `
.hackernews-post > * + * { margin-top: 8px; }
.plugin-body .hackernews-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .hackernews-title { font-size: 20px; line-height: 1.3; }
.plugin-body .hackernews-title > a:first-child { color: inherit; }
.plugin-body .hackernews-host { color: var(--muted-foreground); font-size: 13px; font-weight: 400; white-space: nowrap; }
.hackernews-context { display: flex; gap: 6px; align-items: baseline; color: var(--muted-foreground); font-size: 13px; }
.plugin-body .hackernews-context .icon { width: 14px; height: 14px; transform: translateY(2px); }
.plugin-body .hackernews-context a { color: inherit; font-weight: 500; }
.plugin-body[data-view="card"] .hackernews-context span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.hackernews-text > * + * { margin-top: 0.6em; }
.plugin-body .hackernews-text pre { overflow-x: auto; padding: 8px 12px; border-radius: 8px; background: var(--muted); font-size: 13px; }
.plugin-body[data-view="card"] :is(.hackernews-title, .hackernews-text) { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.plugin-body[data-view="card"] .hackernews-text { font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.plugin-body[data-view="card"] .hackernews-text pre { overflow: hidden; }
.plugin-body .metrics a { color: inherit; }
.hackernews-poll { display: grid; gap: 6px; padding: 0; list-style: none; }
.hackernews-poll li { display: flex; justify-content: space-between; gap: 12px; padding: 6px 12px; border: 1px solid var(--border); border-radius: 8px; font-size: 14px; }
.hackernews-poll b { color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.hackernews-comments { margin-top: 16px; border-top: 1px solid var(--border); }
.hackernews-comments > .hackernews-comment { padding-top: 14px; }
.hackernews-comments > .hackernews-comment + .hackernews-comment { margin-top: 14px; border-top: 1px solid var(--border); }
.hackernews-comment > * + * { margin-top: 6px; }
.plugin-body .hackernews-comment .meta { display: flex; gap: 8px; font-size: 13px; font-variant-numeric: tabular-nums; }
.plugin-body .hackernews-comment .meta a { color: inherit; }
.plugin-body .hackernews-comment .meta a:first-child { color: var(--foreground); font-weight: 500; }
.hackernews-comment .hackernews-text { font-size: 14px; overflow-wrap: anywhere; }
.hackernews-reply { margin-top: 12px; padding-inline-start: 14px; border-inline-start: 2px solid var(--border); }
`,
  render(b, view) {
    const m = b.meta as Meta;
    return html`<article class="hackernews-post">
      ${heading(b, m, view)}
      ${prose(m.paragraphs)}
      ${view === "detail" && m.poll && html`<ul class="hackernews-poll">${m.poll.map((o) => html`<li><span>${o.text}</span><b>${full.format(o.points)}</b></li>`)}</ul>`}
      ${metrics(b, m, view)}
      ${view === "detail" && m.top.length > 0 && html`<section class="hackernews-comments">${m.top.map(thread)}</section>`}
    </article>`;
  },
} satisfies Plugin;
