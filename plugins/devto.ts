import { html, mediaSrc, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Block = { tag: "p" | "h" | "pre"; text: string };
export type Meta = {
  user: string; // username, for the profile link
  avatar?: string;
  description?: string;
  tags: string[];
  reactions?: number;
  comments?: number;
  minutes?: number; // reading time
  body: Block[];
};

/** Markdown inline syntax as plain text: images and liquid tags drop, links keep their words. */
const inline = (s: string) => s
  .replace(/\{%.*?%\}/g, "")
  .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/<\/?[a-z][^>]*>/gi, "")
  .replace(/(\*\*|\*|~~|`)(?=\S)(.+?)\1/g, "$2")
  .replace(/(?<!\w)(__|_)(?=\S)(.+?)\1(?!\w)/g, "$2")
  .trim();

/** DEV's markdown as paragraphs, headings and code; list items and quotes become paragraphs, tables keep their rows as code. */
export function blocks(md: string): Block[] {
  const out: Block[] = [];
  let tag: Block["tag"] = "p";
  let lines: string[] = [];
  let fence: string | undefined;
  const flush = () => {
    if (lines.length) out.push({ tag, text: lines.join(tag === "pre" ? "\n" : " ") });
    lines = [];
    tag = "p";
  };
  for (const line of md.split(/\r?\n/)) {
    if (fence && line.trim().startsWith(fence)) {
      fence = undefined;
      flush();
      continue;
    }
    if (fence) {
      lines.push(line);
      continue;
    }
    const open = line.match(/^\s*(`{3,}|~{3,})/);
    const row = /^\s*\|/.test(line);
    if (open || (row && tag !== "pre")) {
      flush();
      tag = "pre";
      fence = open?.[1];
    }
    if (open) continue;
    if (row) {
      if (!/^[\s|:-]+$/.test(line)) lines.push(line.trim()); // the |---| rule drops
      continue;
    }
    const body = line.replace(/^\s*(?:>\s?)*/, "");
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(body)) {
      flush();
      continue;
    }
    const marker = body.match(/^\s*(#{1,6}|[-*+]|\d+[.)])\s+/);
    const text = inline(marker ? body.slice(marker[0].length) : body);
    if (marker || tag !== "p" || !text) flush();
    if (!text) continue;
    if (marker?.[1]!.startsWith("#")) out.push({ tag: "h", text });
    else lines.push(text);
  }
  flush();
  return out;
}

type Article = {
  title: string; description?: string; cover_image?: string | null; tags?: string[]; public_reactions_count?: number;
  comments_count?: number; reading_time_minutes?: number; published_at?: string; body_markdown?: string;
  user?: { name?: string; username?: string; profile_image_90?: string };
};

const RESERVED = new Set(["t", "top", "latest", "search", "api", "p", "settings", "dashboard", "enter", "tags", "badge", "listings", "videos", "pod"]);

async function read(path: string): Promise<Item> {
  const res = await fetchPublic(`https://dev.to/api/articles/${path}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`DEV returned HTTP ${res.status}`);
  const a = (await res.json()) as Article;
  if (typeof a.title !== "string") throw new Error("Unexpected DEV article");
  const body = blocks(a.body_markdown ?? "");
  const meta: Meta = {
    user: a.user?.username ?? path.split("/")[0]!, avatar: a.user?.profile_image_90, description: a.description, tags: a.tags ?? [],
    reactions: a.public_reactions_count, comments: a.comments_count, minutes: a.reading_time_minutes, body,
  };
  return {
    externalId: path, url: `https://dev.to/${path}`, title: a.title, author: a.user?.name ?? meta.user, createdAt: a.published_at,
    text: body.length ? body.map((b) => b.text).join("\n\n") : a.description ?? "",
    attachments: a.cover_image ? [{ type: "image", url: a.cover_image }] : [], meta,
  };
}

const ICONS = {
  reactions: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  minutes: ["M12 6v6l4 2", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"],
};
const icon = (name: keyof typeof ICONS, label: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${label}">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const count = (name: keyof typeof ICONS, n: number | undefined, label: string) =>
  n != null && html`<span title="${full.format(n)} ${label}">${icon(name, label)}<b>${compact.format(n)}</b></span>`;

export default {
  id: "devto",
  name: "DEV",
  site: "https://dev.to",
  async fromUrl(url, page) {
    const [, user, slug, rest] = url.pathname.split("/");
    if (!/^(www\.)?dev\.to$/.test(url.hostname) || !user || !slug || rest !== undefined || RESERVED.has(user) || slug === "comments") return;
    const path = `${user.toLowerCase()}/${slug}`;
    try {
      return await read(path);
    } catch {
      const meta: Meta = { user, description: page.description, tags: [], body: [] };
      return {
        externalId: path, url: `https://dev.to/${path}`, title: page.title, author: page.author, createdAt: page.publishedAt,
        text: page.description ?? "", attachments: page.image ? [{ type: "image", url: page.image }] : [], meta,
      };
    }
  },
  css: `
.devto-post > * + * { margin-top: 8px; }
.devto-cover { aspect-ratio: 1000 / 420; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body .devto-cover img { height: 100%; }
.devto-head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; white-space: nowrap; }
.devto-head > * { overflow: hidden; text-overflow: ellipsis; }
.plugin-body .devto-head a { color: inherit; font-weight: 500; }
.plugin-body .devto-head .meta { font-size: 13px; }
.plugin-body .devto-head > .avatar { width: 20px; height: 20px; }
.plugin-body .devto-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .devto-title { font-size: 24px; line-height: 1.25; }
.plugin-body .devto-title a { color: inherit; }
.plugin-body[data-view="card"] .devto-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.devto-excerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; color: color-mix(in srgb, var(--foreground) 85%, var(--muted-foreground)); }
.plugin-body .devto-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
.plugin-body[data-view="card"] .devto-tags { flex-wrap: nowrap; overflow: hidden; }
.devto-tags li { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
.devto-body { max-width: 72ch; line-height: 1.65; }
.devto-body > * + * { margin-top: 0.9em; }
.plugin-body .devto-body h4 { margin-top: 1.4em; font-size: 1.15em; }
.plugin-body .devto-body pre { max-height: 560px; overflow: auto; white-space: pre; font-size: 13px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const cover = b.attachments.find((a) => a.type === "image");
    const profile = `https://dev.to/${m.user}`;
    return html`<article class="devto-post">
      ${cover && html`<div class="devto-cover"><img src="${mediaSrc(cover)}" alt="" width="1000" height="420" loading="lazy" /></div>`}
      <header class="devto-head">
        ${m.avatar && html`<img class="avatar" src="${m.avatar}" alt="" width="20" height="20" loading="lazy" />`}
        ${b.author && (view === "detail" ? html`<a href="${profile}">${b.author}</a>` : html`<b>${b.author}</b>`)}
        ${b.createdAt && html`<time class="meta" datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}
      </header>
      <h3 class="devto-title" dir="auto">${view === "detail" ? html`<a href="${b.url}">${b.title}</a>` : b.title}</h3>
      ${m.tags.length > 0 && html`<ul class="devto-tags">${m.tags.map((t) => html`<li>#${t}</li>`)}</ul>`}
      ${view === "card" || m.body.length === 0
        ? m.description && html`<p class="devto-excerpt" dir="auto">${m.description}</p>`
        : html`<div class="devto-body" dir="auto">${m.body.map((x) => (x.tag === "h" ? html`<h4>${x.text}</h4>` : x.tag === "pre" ? html`<pre>${x.text}</pre>` : html`<p>${x.text}</p>`))}</div>`}
      <footer class="metrics">${count("reactions", m.reactions, "reactions")}${count("comments", m.comments, "comments")}${count("minutes", m.minutes, "minute read")}</footer>
    </article>`;
  },
} satisfies Plugin;
