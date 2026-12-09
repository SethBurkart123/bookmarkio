import { html, mediaSrc, type Attachment, type Bookmark, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Raw = Record<string, any>;
type View = "card" | "detail";
type Run = string | { text: string; href: string };
type TextBlock = { kind: "p" | "h" | "quote" | "code"; runs: Run[] };
type Block = TextBlock | { kind: "media"; attachment: number; alt?: string; poster?: string };
type Post = { number: number; url: string; name: string; user: string; avatar?: string; createdAt: string; likes: number; blocks: Block[] };
export type Meta = {
  host: string;
  category?: { name: string; color?: string };
  tags: string[];
  views: number;
  replies: number;
  likes: number;
  post: Post; // the first post, or the linked one
  top: Post[]; // loaded replies, ordered by likes
};

// /t/<id>[/<post>] and /t/<slug>/<id>[/<post>], under any path prefix (a forum in a subfolder).
const TOPIC = /^(.*?)\/t\/(?:(\d+)(?:\/(\d+))?|[^/]+\/(\d+)(?:\/(\d+))?)\/?$/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => {
  const n = e[0] !== "#" ? NaN : e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ENTITIES[e.toLowerCase()] ?? m;
});
const BLOCK = /^(p|li|h[1-6]|pre|blockquote|aside|div|table|tr|hr|details|summary)$/;
const VOID = /^(br|img|hr|input|source|wbr|meta|link)$/;
// The lightbox caption (file name, size) and onebox chrome are noise as text.
const SKIP = /class="[^"]*\b(meta|onebox-metadata|quote-controls)\b/;
const push = (runs: Run[], r: Run) => (typeof r === "string" && typeof runs.at(-1) === "string" ? (runs[runs.length - 1] += r) : runs.push(r));

/** Discourse's cooked HTML as paragraphs, headings, quotes and code, with their links. */
function blocks(cooked: string, base: string, attach: (type: Attachment["type"], url: string) => number): Block[] {
  const out: Block[] = [];
  const open: string[] = []; // open elements; a skipped one is "-name"
  let link: { text: string; href: string } | undefined;
  let next = true; // a block boundary passed
  let video: { poster?: string; hasSource: boolean } | undefined;
  const url = (value: string | undefined) => {
    const u = value && URL.parse(decode(value), base);
    return u && /^https?:$/.test(u.protocol) ? u.href : undefined;
  };
  const target = (kind: TextBlock["kind"]): TextBlock => {
    let b = out.at(-1);
    if (next && kind === "quote" && b?.kind === "quote") push(b.runs, "\n\n");
    else if (next || b?.kind !== kind) out.push((b = { kind, runs: [] }));
    next = false;
    return b!;
  };
  const kind = (): TextBlock["kind"] =>
    open.includes("pre") ? "code" : open.some((e) => e === "blockquote" || e === "aside") ? "quote" : open.some((e) => /^h\d$/.test(e)) ? "h" : "p";
  for (const [, close, tag = "", attrs = "", text] of cooked.matchAll(/<(\/?)(\w+)([^>]*)>|<[^>]*>|([^<]+)/g)) {
    const name = tag.toLowerCase();
    if (text !== undefined) {
      if (open.some((e) => e[0] === "-")) continue;
      const k = kind();
      const s = k === "code" ? decode(text) : decode(text).replace(/\s+/g, " ");
      if (link) link.text += s;
      else if (s.trim() || (!next && out.at(-1)?.kind === k)) push(target(k).runs, s);
    } else if (name === "br") {
      const last = out.at(-1);
      if (!next && last && last.kind !== "media") push(last.runs, "\n");
    } else if (close) {
      const at = Math.max(open.lastIndexOf(name), open.lastIndexOf(`-${name}`));
      if (at >= 0) open.length = at;
      if (BLOCK.test(name)) next = true;
      if (name === "video") video = undefined;
      if (name === "a" && link) {
        const done = link;
        link = undefined;
        if (done.text.trim()) push(target(kind()).runs, done);
      }
    } else if (name) {
      if (!VOID.test(name)) open.push(SKIP.test(attrs) ? `-${name}` : name);
      if (BLOCK.test(name)) next = true;
      if (open.some((e) => e[0] === "-")) continue;
      const attr = (key: string) => attrs.match(new RegExp(`(?:^|\\s)${key}="([^"]*)"`))?.[1];
      const href = name === "a" && url(attr("href"));
      if (href) link = { text: "", href };
      if (name === "video") video = { poster: url(attr("poster")), hasSource: false };
      if (name === "img" || (video && !video.hasSource && (name === "video" || name === "source"))) {
        const src = url(attr("src"));
        if (!src) continue;
        if (name !== "img") video!.hasSource = true;
        const alt = attr("alt");
        out.push({ kind: "media", attachment: attach(name === "img" ? "image" : "video", src),
          alt: alt && decode(alt), poster: name === "img" ? undefined : video?.poster });
        next = true;
      }
    }
  }
  for (const b of out) {
    if (b.kind === "media") continue;
    const [first, last] = [0, b.runs.length - 1];
    if (typeof b.runs[first] === "string") b.runs[first] = b.kind === "code" ? b.runs[first].replace(/^\n+/, "") : b.runs[first].trimStart();
    if (typeof b.runs[last] === "string") b.runs[last] = b.runs[last].trimEnd();
  }
  return out.filter((b) => b.kind === "media" || b.runs.some((r) => r !== ""));
}
const plain = (bs: Block[]) => bs.map((b) => b.kind === "media" ? b.alt : b.runs.map((r) => (typeof r === "string" ? r : r.text)).join("")).filter(Boolean).join("\n\n");

async function get(url: string): Promise<Raw | undefined> {
  // Any site may have this path: a foreign one costs one short failed request before Links takes the link.
  const res = await fetchPublic(url, { headers: { "user-agent": "bookmarkest", accept: "application/json" }, signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  return res?.ok ? res.json().catch(() => undefined) : void (await res?.body?.cancel());
}

const post = (p: Raw, topic: string, attach: Parameters<typeof blocks>[2]): Post => ({
  number: p.post_number, url: new URL(p.post_url || `${topic}/${p.post_number}`, topic).href, name: p.name || p.username, user: p.username, createdAt: p.created_at,
  avatar: p.avatar_template ? new URL(String(p.avatar_template).replace("{size}", "96"), topic).href : undefined,
  likes: p.actions_summary?.find((a: Raw) => a.id === 2)?.count ?? 0, blocks: blocks(p.cooked, topic, attach),
});

const ICONS = {
  views: ["M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0"],
  replies: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  likes: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],
};
const icon = (name: keyof typeof ICONS, label: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${label}">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const prose = (bs: Block[], bookmark: Bookmark, view: View) => bs.length > 0 && html`<div class="discourse-text" dir="auto">${bs.map((b) => {
  if (b.kind === "media") {
    const a = bookmark.attachments[b.attachment];
    if (!a || view === "card") return;
    if (a.type === "image") return html`<img src="${mediaSrc(a)}" alt="${b.alt ?? ""}" loading="lazy" />`;
    if (a.path) return html`<video src="${mediaSrc(a)}" poster="${b.poster}" controls preload="none"></video>`;
    return html`<button type="button" class="discourse-video" data-play="${b.attachment}">
      ${b.poster && html`<img src="${b.poster}" alt="" loading="lazy" />`}<span>Play video</span>
    </button>`;
  }
  const inner = b.runs.map((r) => (typeof r === "string" ? r : html`<a href="${r.href}">${r.text}</a>`));
  return b.kind === "code" ? html`<pre>${inner}</pre>` : b.kind === "quote" ? html`<blockquote>${inner}</blockquote>` : b.kind === "h" ? html`<h4>${inner}</h4>` : html`<p>${inner}</p>`;
})}</div>`;

const byline = (p: Post) => html`<header class="discourse-by">
  ${p.avatar ? html`<img class="avatar" src="${p.avatar}" alt="" width="28" height="28" loading="lazy" />` : html`<span class="avatar"></span>`}
  <b>${p.name}</b>${p.name !== p.user && html`<span class="meta">@${p.user}</span>`}
  <a class="meta" href="${p.url}"><time datetime="${p.createdAt}">${day.format(new Date(p.createdAt))}</time></a>
  ${p.likes > 0 && html`<span class="meta discourse-likes">${icon("likes", "Likes")}${compact.format(p.likes)}</span>`}
</header>`;

function metrics(b: Bookmark, m: Meta, view: View) {
  const count = (name: keyof typeof ICONS, n: number) =>
    html`<span title="${full.format(n)} ${name}">${icon(name, name[0]!.toUpperCase() + name.slice(1))}<b>${compact.format(n)}</b></span>`;
  return html`<footer class="metrics">${count("views", m.views)}${count("replies", m.replies)}${count("likes", m.likes)}
    ${view === "card" && html`<span>${m.post.user}</span>${b.createdAt && html`<span><time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time></span>`}`}</footer>`;
}

export default {
  id: "discourse",
  name: "Discourse",
  site: "https://www.discourse.org",
  // Any host may run Discourse: the path shape is the claim, and the forum's topic JSON confirms it or the link passes to Links.
  async fromUrl(url) {
    const m = url.pathname.match(TOPIC);
    if (!m) return;
    const base = url.origin + m[1];
    const n = Number(m[3] ?? m[5] ?? 1);
    const t = await get(`${base}/t/${m[2] ?? m[4]}${n > 1 ? `/${n}` : ""}.json`);
    const posts: Raw[] | undefined = t?.post_stream?.posts;
    if (!t || !Array.isArray(posts) || typeof t.fancy_title !== "string" || typeof t.posts_count !== "number" || !posts.every((p) => typeof p?.cooked === "string")) return;
    const focal = posts.find((p) => p.post_number === n) ?? posts[0];
    if (!focal) return;
    const c = t.category_id != null ? (await get(`${base}/c/${t.category_id}/show.json`))?.category : undefined;
    const topic = `${base}/t/${t.slug || "topic"}/${t.id}`;
    const attachments: Attachment[] = [];
    const indices = new Map<string, number>();
    const attach = (type: Attachment["type"], url: string) => {
      const key = type + ":" + url;
      const existing = indices.get(key);
      if (existing !== undefined) return existing;
      const index = attachments.push({ type, url }) - 1;
      indices.set(key, index);
      return index;
    };
    if (t.image_url) attach("image", new URL(t.image_url, url.origin).href);
    const meta: Meta = {
      host: url.hostname,
      category: typeof c?.name === "string" ? { name: c.name, color: /^[\da-f]{6}$/i.test(c.color) ? c.color : undefined } : undefined,
      tags: (t.tags ?? []).map((g: string | Raw) => (typeof g === "string" ? g : g.name)),
      views: t.views ?? 0, replies: Math.max(0, t.posts_count - 1), likes: t.like_count ?? 0,
      post: post(focal, topic, attach),
      top: posts.filter((p) => p !== focal && p.post_number > 1 && p.post_type === 1).map((p) => post(p, topic, attach)).sort((a, b) => b.likes - a.likes),
    };
    const suffix = n > 1 ? `/${n}` : "";
    return {
      externalId: `${base}/t/${t.id}${suffix}`, url: topic + suffix, title: t.title, author: meta.post.user, createdAt: meta.post.createdAt,
      text: [meta.post, ...meta.top].map((p) => plain(p.blocks)).join("\n\n"),
      attachments,
      meta,
    } satisfies Item;
  },
  css: `
.discourse-post > * + * { margin-top: 8px; }
.plugin-body .discourse-where { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 13px; }
.discourse-chip { display: inline-flex; align-items: center; gap: 5px; color: var(--foreground); }
.discourse-swatch { width: 9px; height: 9px; flex: none; border-radius: 2px; }
.discourse-tag { padding: 0 6px; border-radius: 4px; background: var(--muted); line-height: 20px; }
.plugin-body .discourse-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .discourse-title { font-size: 20px; line-height: 1.3; }
.plugin-body .discourse-title a { color: inherit; }
.discourse-text > * + * { margin-top: 0.6em; }
.discourse-text :is(p, h4, blockquote) { white-space: pre-line; }
.plugin-body .discourse-text blockquote { padding-inline-start: 12px; border-inline-start: 3px solid var(--border); color: var(--muted-foreground); }
.plugin-body .discourse-text pre { overflow-x: auto; padding: 8px 12px; border-radius: 8px; background: var(--muted); font-size: 13px; white-space: pre; }
.plugin-body[data-view="card"] .discourse-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.plugin-body[data-view="card"] .discourse-text pre { overflow: hidden; }
.plugin-body[data-view="card"] .discourse-post > img { aspect-ratio: 16 / 9; max-height: 280px; }
.discourse-by { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 14px; }
.plugin-body .discourse-by .avatar { width: 28px; height: 28px; }
.discourse-by b { font-weight: 600; }
.plugin-body .discourse-by a { margin-left: auto; color: var(--muted-foreground); }
.discourse-likes { display: inline-flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; }
.plugin-body .discourse-likes .icon { width: 14px; height: 14px; }
.discourse-replies { margin-top: 16px; border-top: 1px solid var(--border); }
.discourse-replies > article { padding-top: 14px; }
.discourse-replies > article + article { margin-top: 14px; border-top: 1px solid var(--border); }
.discourse-replies > article > * + * { margin-top: 6px; }
.discourse-video { display: grid; place-items: center; min-height: 84px; width: 100%; color: white; border-radius: 8px; overflow: hidden; }
.discourse-video img, .discourse-video span { grid-area: 1 / 1; }
.discourse-video span { z-index: 1; padding: 4px 8px; border-radius: 4px; background: #18181b; }
.discourse-replies .discourse-text { font-size: 14px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const image = b.attachments[0];
    const hasInlineCover = [m.post, ...m.top].some((p) => p.blocks.some((block) => block.kind === "media" && block.attachment === 0));
    return html`<article class="discourse-post">
      <p class="meta discourse-where"><span>${m.host}</span>
        ${m.category && html`<span class="discourse-chip">${m.category.color && html`<svg class="discourse-swatch" viewBox="0 0 1 1" aria-hidden="true"><rect width="1" height="1" fill="#${m.category.color}" /></svg>`}${m.category.name}</span>`}
        ${m.tags.map((t) => html`<span class="discourse-tag">${t}</span>`)}</p>
      <h3 class="discourse-title" dir="auto">${view === "detail" ? html`<a href="${b.url}">${b.title}</a>` : b.title}</h3>
      ${view === "detail" && byline(m.post)}
      ${prose(m.post.blocks, b, view)}
      ${image?.type === "image" && (view === "card" || !hasInlineCover) && html`<img src="${mediaSrc(image)}" alt="" width="16" height="9" loading="lazy" />`}
      ${metrics(b, m, view)}
      ${view === "detail" && m.top.length > 0 && html`<section class="discourse-replies">${m.top.map((p) => html`<article>${byline(p)}${prose(p.blocks, b, view)}</article>`)}</section>`}
    </article>`;
  },
} satisfies Plugin;
