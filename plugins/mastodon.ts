import { html, mediaSrc, type Attachment, type Bookmark, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Raw = Record<string, any>;
type View = "card" | "detail";
type Run = string | { text: string; href: string };
type Author = { name: string; user: string; instance: string; avatar?: string; url: string };
type Media = { attachment: number; type: "image" | "video" | "gifv"; poster?: string; alt?: string; width?: number; height?: number };
type Post = {
  id: string; url: string; createdAt: string; author: Author;
  runs: Run[]; // the content: text with its links, paragraphs as blank lines
  warning?: string; sensitive: boolean; language?: string; replyingTo?: string;
  media: Media[]; counts: { replies: number; boosts: number; favourites: number };
  poll?: { options: { title: string; votes: number }[]; voters: number; closed: boolean };
  card?: { url: string; title: string; image?: string };
};
type Meta = Omit<Post, "id" | "url" | "createdAt"> & { quoted?: Post };

// The status paths of Mastodon's web UI, for local and remote accounts, and its ActivityPub id.
const STATUS = /^\/(?:@[\w.-]+(?:@[\w.-]+)?|users\/[\w.-]+\/statuses)\/(\d+)\/?$/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => {
  const n = e[0] !== "#" ? NaN : e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ENTITIES[e] ?? m;
});
const BLOCK = /^(p|li|blockquote|pre|h[1-6])$/;

/** The status HTML as text and links. Mastodon hides "invisible" spans, ends "ellipsis" ones with …, and drops the RE: line of a quote. */
function runs(content: string): Run[] {
  const out: Run[] = [];
  const open: string[] = []; // classes of the open spans and paragraphs
  let link: { text: string; href: string } | undefined;
  const add = (s: string) => {
    if (open.some((c) => /\b(invisible|quote-inline)\b/.test(c))) return;
    if (link) link.text += s;
    else if (typeof out.at(-1) === "string") out[out.length - 1] += s;
    else out.push(s);
  };
  for (const [, close, tag = "", attrs = "", text] of content.matchAll(/<(\/?)(\w+)([^>]*)>|<[^>]*>|([^<]+)/g)) {
    if (text) add(decode(text));
    const name = tag.toLowerCase();
    if (name === "br") add("\n");
    if (BLOCK.test(name)) add("\n\n");
    if (name === "span" || name === "p") {
      if (!close) open.push(attrs.match(/class="([^"]*)"/)?.[1] ?? "");
      else if (open.pop()?.includes("ellipsis")) add("…");
    }
    if (name === "a" && !close) {
      const href = decode(attrs.match(/href="([^"]*)"/)?.[1] ?? "");
      link = /^https?:\/\//i.test(href) ? { text: "", href } : undefined;
    } else if (name === "a" && link) {
      const done = link;
      link = undefined;
      if (done.text) out.push(done);
    }
  }
  if (typeof out[0] === "string") out[0] = out[0].trimStart();
  const end = out.length - 1;
  if (typeof out[end] === "string") out[end] = out[end].trimEnd();
  return out.map((r) => (typeof r === "string" ? r.replace(/\s*\n\s*\n\s*/g, "\n\n") : r)).filter((r) => r !== "");
}
const plain = (rs: Run[]) => rs.map((r) => (typeof r === "string" ? r : r.text)).join("");

function post(s: Raw, attachments: Attachment[]): Post {
  const a = s.account;
  const [user, instance = new URL(a.url).hostname] = String(a.acct).split("@");
  const media = (s.media_attachments ?? []).flatMap((m: Raw): Media[] => {
    const url = m.url || m.remote_url;
    if (!url || !/^https?:\/\//i.test(url) || !["image", "video", "gifv"].includes(m.type)) return [];
    return [{
      attachment: attachments.push({ type: m.type === "image" ? "image" : "video", url }) - 1,
      type: m.type, poster: m.type === "image" ? undefined : m.preview_url, alt: m.description ?? undefined,
      width: m.meta?.original?.width, height: m.meta?.original?.height,
    }];
  });
  const poll = s.poll && { options: s.poll.options.map((o: Raw) => ({ title: o.title, votes: o.votes_count ?? 0 })),
    voters: s.poll.voters_count ?? s.poll.votes_count ?? 0, closed: !!s.poll.expired };
  return {
    id: s.uri, url: s.url ?? s.uri, createdAt: s.created_at, language: s.language ?? undefined,
    author: { name: a.display_name || a.username, user: user!, instance, avatar: a.avatar_static, url: a.url },
    runs: runs(s.content), warning: s.spoiler_text || undefined, sensitive: !!s.sensitive, media, poll,
    replyingTo: s.mentions?.find((m: Raw) => m.id === s.in_reply_to_account_id && m.id !== a.id)?.acct,
    counts: { replies: s.replies_count ?? 0, boosts: s.reblogs_count ?? 0, favourites: s.favourites_count ?? 0 },
    card: s.card?.url && s.card.title ? { url: s.card.url, title: s.card.title, image: s.card.image ?? undefined } : undefined,
  };
}

const ICONS = {
  replies: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  boosts: ["m2 9 3-3 3 3", "M13 18H7a2 2 0 0 1-2-2V6", "m22 15-3 3-3-3", "M11 6h6a2 2 0 0 1 2 2v10"],
  favourites: ["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"],
  voters: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
  reply: ["M20 18v-2a4 4 0 0 0-4-4H4", "m9 17-5-5 5-5"],
  sensitive: ["M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49", "M14.084 14.158a3 3 0 0 1-4.242-4.242", "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143", "m2 2 20 20"],
  play: ["M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function header(p: Post, view: View, quoted?: boolean) {
  const time = (view === "card" || quoted) && p.createdAt && html`<a class="meta mastodon-time" href="${p.url}"><time datetime="${p.createdAt}">${day.format(new Date(p.createdAt))}</time></a>`;
  return html`<header class="mastodon-head">
    ${p.author.avatar ? html`<img class="avatar" src="${p.author.avatar}" alt="" width="36" height="36" loading="lazy" />` : html`<span class="avatar"></span>`}
    <a class="mastodon-who" href="${p.author.url}"><b>${p.author.name}</b><span class="meta">@${p.author.user}<span class="mastodon-instance">@${p.author.instance}</span></span></a>${time}
  </header>`;
}

function media(p: Post, b: Bookmark, view: View) {
  if (!p.media.length) return;
  const cell = (m: Media) => {
    const a = b.attachments[m.attachment];
    const [width, height] = m.width && m.height ? [m.width, m.height] : [16, 9];
    if (view === "detail" && a?.path && m.type !== "image")
      return html`<div class="mastodon-m"><video src="${mediaSrc(a)}" poster="${m.poster}" width="${width}" height="${height}" controls preload="none" ${m.type === "gifv" && html`loop muted`}></video></div>`;
    const src = m.type === "image" ? a && mediaSrc(a) : m.poster;
    return html`<div class="mastodon-m" ${m.type !== "image" && html`data-play="${view === "detail" && a ? m.attachment : ""}"`}>
      ${src && html`<img src="${src}" alt="${m.alt ?? ""}" title="${m.alt}" width="${width}" height="${height}" loading="lazy" />`}
      ${m.type !== "image" && html`<span class="mastodon-play">${icon("play", "Video")}</span>`}
    </div>`;
  };
  const grid = html`<div class="media mastodon-n${p.media.length}">${p.media.map(cell)}</div>`;
  return p.sensitive && !p.warning ? html`<details class="mastodon-fold"><summary>${icon("sensitive", "Sensitive media")}</summary>${grid}</details>` : grid;
}

function poll(p: Post) {
  if (!p.poll) return;
  const { options, voters, closed } = p.poll;
  const top = Math.max(...options.map((o) => o.votes));
  return html`<ul class="mastodon-poll">${options.map((o) => {
    const share = voters ? Math.round((o.votes / voters) * 100) : 0;
    return html`<li class="${closed && o.votes === top && "mastodon-top"}"><span>${o.title}</span><b>${share}%</b><progress max="100" value="${share}">${share}%</progress></li>`;
  })}<li class="meta">${icon("voters", "Voters")}${full.format(voters)}</li></ul>`;
}

/** A post's text, media, poll and link preview; folded under its content warning. */
function content(p: Post, b: Bookmark, view: View) {
  const text = p.runs.length && html`<p class="text" dir="auto" lang="${p.language}">${p.runs.map((r) => (typeof r === "string" ? r : html`<a href="${r.href}">${r.text}</a>`))}</p>`;
  const preview = !p.media.length && !p.poll && p.card && html`<a class="mastodon-card" href="${p.card.url}">
    ${p.card.image && html`<img src="${p.card.image}" alt="" width="1200" height="630" loading="lazy" />`}
    <span><span class="meta">${new URL(p.card.url).hostname.replace(/^www\./, "")}</span><span>${p.card.title}</span></span></a>`;
  const body = html`${text}${media(p, b, view)}${poll(p)}${preview}`;
  return p.warning ? html`<details class="mastodon-fold"><summary dir="auto">${p.warning}</summary>${body}</details>` : body;
}

export default {
  id: "mastodon",
  name: "Mastodon",
  site: "https://joinmastodon.org",
  // Any host may run Mastodon: the path shape is the claim, and the instance's public API confirms it or the link passes to Links.
  async fromUrl(url) {
    const id = url.pathname.match(STATUS)?.[1];
    if (!id) return;
    const res = await fetchPublic(`${url.origin}/api/v1/statuses/${id}`, {
      headers: { "user-agent": "bookmarkest", accept: "application/json" }, signal: AbortSignal.timeout(8000),
    }).catch(() => undefined);
    const raw: Raw | undefined = res?.ok ? await res.json().catch(() => undefined) : await res?.body?.cancel();
    const s = raw?.reblog ?? raw;
    if (typeof s?.uri !== "string" || typeof s.content !== "string" || typeof s.account?.acct !== "string") return;
    const attachments: Attachment[] = [];
    const { id: externalId, url: link, createdAt, ...body } = post(s, attachments);
    const q = s.quote?.quoted_status;
    const meta: Meta = { ...body, quoted: q?.uri && q.account ? post(q, attachments) : undefined };
    const quoted = meta.quoted && `\n\n${meta.quoted.author.name} (@${meta.quoted.author.user}@${meta.quoted.author.instance}): ${plain(meta.quoted.runs)}`;
    const text = [body.warning, plain(body.runs), ...(body.poll?.options.map((o) => o.title) ?? [])].filter(Boolean).join("\n\n") + (quoted || "");
    return { externalId, url: link, createdAt, author: `${body.author.name} (@${body.author.user}@${body.author.instance})`, text, attachments, meta } satisfies Item;
  },
  css: `
.mastodon-post > * + * { margin-top: 10px; }
.mastodon-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.plugin-body .mastodon-who { display: grid; min-width: 0; color: inherit; line-height: 1.3; text-decoration: none; }
.mastodon-who > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mastodon-who b { font-weight: 600; }
.mastodon-instance { opacity: 0.7; }
.plugin-body .mastodon-time { flex: none; align-self: flex-start; margin-left: auto; color: var(--muted-foreground); }
.plugin-body[data-view="detail"] .mastodon-post > .mastodon-head .avatar { width: 40px; height: 40px; }
.plugin-body[data-view="card"] .mastodon-post .text { -webkit-line-clamp: 3; }
.mastodon-post > time { display: block; }
.plugin-body .mastodon-fold > summary { color: var(--muted-foreground); }
.plugin-body .mastodon-fold > summary .icon { display: inline; vertical-align: -3px; }
.mastodon-n2, .mastodon-n3, .mastodon-n4 { aspect-ratio: 16 / 9; grid-template-rows: minmax(0, 1fr); }
.mastodon-n3, .mastodon-n4 { grid-template-rows: repeat(2, minmax(0, 1fr)); }
.mastodon-n3 > :first-child { grid-row: span 2; }
.mastodon-m[data-play]:not(:has(img)) { aspect-ratio: 16 / 9; }
.mastodon-m { position: relative; min-height: 0; background: var(--muted); }
.mastodon-play { position: absolute; top: 50%; left: 50%; display: grid; place-items: center; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 9999px; color: #fff; background: rgb(0 0 0 / 0.65); }
.plugin-body .mastodon-play .icon { width: 18px; height: 18px; fill: currentColor; stroke: none; }
.plugin-body .mastodon-poll { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; font-size: 14px; }
.mastodon-poll > li:not(.meta) { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; row-gap: 4px; }
.mastodon-poll b { font-weight: 500; font-variant-numeric: tabular-nums; }
.mastodon-poll progress { grid-column: 1 / -1; appearance: none; width: 100%; height: 6px; border: 0; border-radius: 3px; overflow: hidden; background: var(--muted); }
.mastodon-poll progress::-webkit-progress-bar { background: var(--muted); }
.mastodon-poll progress::-webkit-progress-value { background: color-mix(in srgb, var(--muted-foreground) 55%, transparent); }
.mastodon-poll .mastodon-top progress::-webkit-progress-value { background: var(--brand); }
.mastodon-poll .mastodon-top > span { font-weight: 600; }
.mastodon-poll > .meta { display: flex; align-items: center; gap: 4px; font-size: 13px; font-variant-numeric: tabular-nums; }
.plugin-body a.mastodon-card { display: block; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; color: inherit; text-decoration: none; }
.plugin-body a.mastodon-card:hover { background: var(--accent); }
.plugin-body a.mastodon-card img { aspect-ratio: 1200 / 630; border-radius: 0; outline: none; border-bottom: 1px solid var(--border); }
.mastodon-card > span { display: grid; gap: 2px; padding: 10px 12px; font-size: 14px; line-height: 1.4; }
.plugin-body .quote .mastodon-head .avatar { width: 20px; height: 20px; }
.plugin-body .quote .mastodon-who { display: flex; gap: 6px; align-items: baseline; }
.plugin-body .quote > * + * { margin-top: 8px; }
.mastodon-context { display: flex; align-items: center; gap: 6px; color: var(--muted-foreground); font-size: 13px; }
.plugin-body .mastodon-context .icon { width: 14px; height: 14px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const p: Post = { ...m, id: b.externalId, url: b.url, createdAt: b.createdAt ?? "" };
    return html`<article class="mastodon-post">
      ${m.replyingTo && html`<p class="mastodon-context">${icon("reply", "Replying to")}<span>@${m.replyingTo}</span></p>`}
      ${header(p, view)}
      ${content(p, b, view)}
      ${m.quoted && html`<div class="quote">${header(m.quoted, view, true)}${content(m.quoted, b, view)}</div>`}
      ${view === "detail" && p.createdAt && html`<time class="meta" datetime="${p.createdAt}">${moment.format(new Date(p.createdAt))}</time>`}
      <footer class="metrics">${(["replies", "boosts", "favourites"] as const).map((key) => {
        const n = m.counts[key];
        return html`<span title="${full.format(n)}">${icon(key, key[0]!.toUpperCase() + key.slice(1))}<b>${n ? compact.format(n) : ""}</b></span>`;
      })}</footer>
    </article>`;
  },
} satisfies Plugin;
