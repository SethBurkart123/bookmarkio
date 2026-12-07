import { html, type Bookmark, type Html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

const origin = "https://lobste.rs";
const story = (id: string) => `${origin}/s/${id}`;
const user = (name: string) => `${origin}/~${encodeURIComponent(name)}`;

type Comment = { id: string; author: string; createdAt: string; score: number; text: string; reply?: Comment };
export type Meta = {
  link?: string; // the article; absent for a text post
  score?: number;
  comments?: number;
  tags: string[];
  description: string;
  top: Comment[]; // the first 8 top-level comments (Lobsters' order), each with its first reply
};

/** lobste.rs/s/<id>.json */
type Raw = {
  short_id: string; created_at: string; title: string; url: string; score: number; comment_count: number; description_plain: string;
  submitter_user: string; tags: string[];
  comments: { short_id: string; created_at: string; score: number; comment_plain: string; depth: number; parent_comment: string | null;
    commenting_user: string; is_deleted: boolean; is_moderated: boolean }[];
};

async function read(id: string): Promise<Item> {
  const res = await fetchPublic(`${story(id)}.json`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Lobsters returned HTTP ${res.status}`);
  const s = (await res.json()) as Raw;
  if (s.short_id !== id || !Array.isArray(s.comments)) throw new Error("Unexpected Lobsters story");
  const live = s.comments.filter((c) => !c.is_deleted && !c.is_moderated);
  const comment = (c: Raw["comments"][number]): Comment =>
    ({ id: c.short_id, author: c.commenting_user, createdAt: c.created_at, score: c.score, text: c.comment_plain.replace(/\r\n/g, "\n").trim() });
  const top = live.filter((c) => c.depth === 0).slice(0, 8).map((c) => {
    const reply = live.find((r) => r.parent_comment === c.short_id);
    return { ...comment(c), reply: reply && comment(reply) };
  });
  const meta: Meta = {
    link: /^https?:\/\//i.test(s.url) ? s.url : undefined, score: s.score, comments: s.comment_count, tags: s.tags,
    description: s.description_plain.replace(/\r\n/g, "\n").trim(), top,
  };
  const replies = top.flatMap((c) => [c, ...(c.reply ? [c.reply] : [])]);
  return {
    externalId: id, url: story(id), title: s.title, author: s.submitter_user, createdAt: s.created_at, attachments: [], meta,
    text: [meta.description, ...replies.map((c) => c.text)].filter(Boolean).join("\n\n"),
  };
}

type View = "card" | "detail";

const ICONS = {
  score: ["M9 18v-6H5l7-7 7 7h-4v6H9z"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
};
const icon = (name: keyof typeof ICONS, label: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${label}">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** "5m", "3h", "Mar 3", "Mar 3, 2024"; the full date for the opened story itself. */
function when(iso: string, view: View) {
  const date = new Date(iso);
  const s = (Date.now() - date.getTime()) / 1000;
  const text = view === "detail" || date.getFullYear() !== new Date().getFullYear() ? day.format(date)
    : s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : monthDay.format(date);
  return html`<time datetime="${iso}">${text}</time>`;
}

const prose = (text: string) => text && html`<p class="lobsters-text" dir="auto">${text}</p>`;

const thread = (c: Comment): Html => html`<div class="lobsters-comment">
  <p class="meta"><a href="${user(c.author)}">${c.author}</a><a href="${origin}/c/${c.id}">${when(c.createdAt, "card")}</a><span title="${full.format(c.score)} points">${icon("score", "points")}${compact.format(c.score)}</span></p>
  ${prose(c.text)}
  ${c.reply && html`<div class="lobsters-reply">${thread(c.reply)}</div>`}
</div>`;

function metrics(b: Bookmark, m: Meta, view: View) {
  const count = (name: keyof typeof ICONS, n: number | undefined, label: string, href?: string) => {
    if (n == null) return;
    const inner = html`${icon(name, label)}<b>${compact.format(n)}</b>`;
    return href ? html`<a href="${href}" title="${full.format(n)} ${label}">${inner}</a>` : html`<span title="${full.format(n)} ${label}">${inner}</span>`;
  };
  return html`<footer class="metrics">
    ${count("score", m.score, "points")}
    ${count("comments", m.comments, "comments", view === "detail" ? b.url : undefined)}
    ${b.author && html`<span>${view === "detail" ? html`<a href="${user(b.author)}">${b.author}</a>` : b.author}</span>`}
    ${b.createdAt && html`<span>${when(b.createdAt, view)}</span>`}
  </footer>`;
}

export default {
  id: "lobsters",
  name: "Lobsters",
  site: "https://lobste.rs",
  async fromUrl(url, page) {
    const id = /^(www\.)?lobste\.rs$/.test(url.hostname) ? url.pathname.match(/^\/s\/([a-z0-9]+)(?:\/[^/]*)?\/?$/)?.[1] : undefined;
    if (!id) return;
    try {
      return await read(id);
    } catch {
      const meta: Meta = { tags: [], description: page.description ?? "", top: [] };
      return { externalId: id, url: story(id), title: page.title, text: page.description ?? "", meta };
    }
  },
  css: `
.lobsters-post > * + * { margin-top: 8px; }
.plugin-body .lobsters-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .lobsters-title { font-size: 20px; line-height: 1.3; }
.plugin-body .lobsters-title > a:first-child { color: inherit; }
.plugin-body .lobsters-host { color: var(--muted-foreground); font-size: 13px; font-weight: 400; white-space: nowrap; }
.plugin-body .lobsters-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
.plugin-body[data-view="card"] .lobsters-tags { flex-wrap: nowrap; overflow: hidden; }
.lobsters-tags li { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
.lobsters-text { white-space: pre-line; }
.plugin-body[data-view="card"] :is(.lobsters-title, .lobsters-text) { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.plugin-body[data-view="card"] .lobsters-text { font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.plugin-body .metrics a { color: inherit; }
.lobsters-comments { margin-top: 16px; border-top: 1px solid var(--border); }
.lobsters-comments > .lobsters-comment { padding-top: 14px; }
.lobsters-comments > .lobsters-comment + .lobsters-comment { margin-top: 14px; border-top: 1px solid var(--border); }
.lobsters-comment > * + * { margin-top: 6px; }
.plugin-body .lobsters-comment .meta { display: flex; align-items: center; gap: 8px; font-size: 13px; font-variant-numeric: tabular-nums; }
.plugin-body .lobsters-comment .meta a { color: inherit; }
.plugin-body .lobsters-comment .meta a:first-child { color: var(--foreground); font-weight: 500; }
.plugin-body .lobsters-comment .meta span { display: inline-flex; align-items: center; gap: 2px; }
.plugin-body .lobsters-comment .meta .icon { width: 14px; height: 14px; }
.lobsters-comment .lobsters-text { font-size: 14px; overflow-wrap: anywhere; }
.lobsters-reply { margin-top: 12px; padding-inline-start: 14px; border-inline-start: 2px solid var(--border); }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const site = m.link && URL.parse(m.link)?.hostname.replace(/^www\./, "");
    return html`<article class="lobsters-post">
      <h3 class="lobsters-title" dir="auto">${view === "detail" ? html`<a href="${m.link ?? b.url}">${b.title}</a>` : b.title}${site && html` <a class="lobsters-host" href="${m.link}">${site}</a>`}</h3>
      ${m.tags.length > 0 && html`<ul class="lobsters-tags">${m.tags.map((t) => html`<li>${t}</li>`)}</ul>`}
      ${prose(m.description)}
      ${metrics(b, m, view)}
      ${view === "detail" && m.top.length > 0 && html`<section class="lobsters-comments">${m.top.map(thread)}</section>`}
    </article>`;
  },
} satisfies Plugin;
