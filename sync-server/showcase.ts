import type { PublicData, PublicItem } from "./public-data";

const esc = (v: unknown) => Bun.escapeHTML(typeof v === "string" ? v : "");
const PLATFORMS: Record<string, string> = { x: "X", youtube: "YouTube", reddit: "Reddit", github: "GitHub", web: "Web", hackernews: "Hacker News" };
const platform = (id: string) => PLATFORMS[id] ?? (id ? id[0]!.toUpperCase() + id.slice(1) : "Web");

/** An outbound link only for http(s) without credentials; anything else renders as text. */
function safeHref(raw: string, schemes = ["http:", "https:"]) {
  try {
    const u = new URL(raw);
    return schemes.includes(u.protocol) && !u.username && !u.password ? u.href : "";
  } catch {
    return "";
  }
}
const host = (href: string) => (href ? new URL(href).hostname.replace(/^www\./, "") : "");
const date = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);
const image = (item: PublicItem, base: string) => {
  const hash = item.images?.find((h) => /^[a-f0-9]{64}$/.test(h));
  return hash ? `${base}/blob/${hash}` : "";
};

function card(item: PublicItem, base: string, compact = false) {
  const href = safeHref(item.url);
  const thumb = compact ? "" : image(item, base);
  const text = item.text.trim();
  const title = text.startsWith(item.title) ? "" : item.title; // the projection titles untitled posts with their text
  const excerpt = compact ? (title ? "" : clip(text, 160)) : clip(text, 420);
  const tags = item.tags.length ? `<ul class="tags">${item.tags.map((t) => `<li>#${esc(t)}</li>`).join("")}</ul>` : "";
  const when = date(item.savedAt);
  return `<article class="card${compact ? " compact" : ""}${thumb ? " has-thumb" : ""}">
${thumb ? `<img class="thumb" src="${esc(thumb)}" alt="" loading="lazy" decoding="async">` : ""}<div class="body">
<p class="meta"><span class="badge" data-p="${esc(item.plugin)}">${esc(platform(item.plugin))}</span>${item.author ? `<span class="author">${esc(item.author)}</span>` : ""}${when ? `<time datetime="${esc(item.savedAt)}">${when}</time>` : ""}</p>
${title ? `<h3>${esc(title)}</h3>` : ""}${excerpt ? `<p class="${title ? "excerpt" : "lead"}">${esc(excerpt)}</p>` : ""}
${item.note && !compact ? `<blockquote class="note">${esc(item.note)}</blockquote>` : ""}${compact ? "" : tags}
${href ? `<a class="open" href="${esc(href)}" aria-label="${esc(`${clip(item.title, 80)} (${host(href)})`)}" rel="noopener noreferrer nofollow ugc">${esc(host(href))}<span aria-hidden="true"> ↗</span></a>` : ""}
</div></article>`;
}

// ---- Markdown: a deliberate subset. Input is escaped piecewise; only these constructs emit tags.
const REF = /(!?)\[\[(item|creator|page|bookmark):([^\]|]+)(?:\|(?:compact|\d+))?\]\]/;
const INLINE = new RegExp(
  [/`([^`]+)`/, /!\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/, /\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/, /\*\*(.+?)\*\*/, /(?<![\w*])[*_](?![\s*_])(.+?)(?<!\s)[*_](?![\w*])/, REF, /<(https?:\/\/[^>\s]+)>/]
    .map((r) => r.source).join("|"), "g");

function inline(src: string, items: PublicItem[]): string {
  let out = "", last = 0;
  for (const m of src.matchAll(INLINE)) {
    out += esc(src.slice(last, m.index));
    last = m.index! + m[0].length;
    const [, code, alt, label, url, bold, em, , kind, token, auto] = m;
    if (code != null) out += `<code>${esc(code)}</code>`;
    else if (alt != null) out += esc(alt); // no third-party media on a public page
    else if (label != null) {
      const href = safeHref(url!, ["http:", "https:", "mailto:"]);
      out += href ? `<a href="${esc(href)}" rel="noopener noreferrer nofollow ugc">${inline(label, items)}</a>` : inline(label, items);
    } else if (bold != null) out += `<strong>${inline(bold, items)}</strong>`;
    else if (em != null) out += `<em>${inline(em, items)}</em>`;
    else if (kind != null) out += mention(kind, token!, items);
    else if (auto != null) {
      const href = safeHref(auto);
      out += href ? `<a href="${esc(href)}" rel="noopener noreferrer nofollow ugc">${esc(auto)}</a>` : esc(auto);
    }
  }
  return out + esc(src.slice(last));
}

const decode = (t: string) => { try { return decodeURIComponent(t); } catch { return ""; } };
const itemAt = (token: string, items: PublicItem[]) => (/^\d+$/.test(token) ? items[+token] : undefined);

function mention(kind: string, token: string, items: PublicItem[]) {
  if (kind === "creator") return `<span class="mention">@${esc(decode(token.slice(token.indexOf(":") + 1)))}</span>`;
  const item = kind === "item" && itemAt(token, items);
  if (!item) return ""; // private or unshared references disappear
  const label = esc(item.title || clip(item.text, 60) || item.author || host(safeHref(item.url)));
  const href = safeHref(item.url);
  return href
    ? `<a class="mention" href="${esc(href)}" rel="noopener noreferrer nofollow ugc"><span class="badge" data-p="${esc(item.plugin)}">${esc(platform(item.plugin))}</span>${label}</a>`
    : `<span class="mention">${label}</span>`;
}

export function markdown(src: string, items: PublicItem[], base: string): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list = null as { tag: string; rows: string[] } | null;
  const flush = () => {
    if (para.length) out.push(`<p>${para.map((l) => inline(l, items)).join("<br>")}</p>`);
    if (list) out.push(`<${list.tag}>${list.rows.map((r) => `<li>${inline(r, items)}</li>`).join("")}</${list.tag}>`);
    para = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) body.push(lines[i]!);
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const embed = line.trim().match(new RegExp(`^${REF.source}$`));
    if (embed && (embed[1] || embed[2] === "page")) {
      flush();
      const item = embed[1] && embed[2] === "item" && itemAt(embed[3]!, items);
      if (item) out.push(`<div class="embed">${card(item, base, line.includes("|compact"))}</div>`);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    const quote = line.match(/^>\s?(.*)$/);
    const bullet = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/);
    if (heading) {
      flush();
      const level = Math.min(heading[1]!.length + 1, 6);
      out.push(`<h${level}>${inline(heading[2]!, items)}</h${level}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push("<hr>");
    } else if (quote) {
      flush();
      const body = [quote[1]!];
      while (lines[i + 1]?.startsWith(">")) body.push(lines[++i]!.replace(/^>\s?/, ""));
      out.push(`<blockquote>${body.map((l) => inline(l, items)).join("<br>")}</blockquote>`);
    } else if (bullet) {
      const tag = bullet[1] ? "ol" : "ul";
      if (para.length || list?.tag !== tag) flush();
      (list ??= { tag, rows: [] }).rows.push(bullet[2]!);
    } else if (!line.trim()) flush();
    else {
      if (list) flush();
      para.push(line.trim());
    }
  }
  flush();
  return out.join("\n");
}

// ---- Page
export function renderShowcase(data: PublicData & { description?: string }, base: string): string {
  const items = [...data.items].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const note = data.kind === "page";
  const first = (note ? data.items : items).find((i) => image(i, base));
  const description = data.description?.trim() || (note ? clip((data.markdown ?? "").replace(/\[\[[^\]]*\]\]|[#>*_`!]/g, "").replace(/\s+/g, " ").trim(), 200) : `${items.length} saved links`);
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.plugin, (counts.get(i.plugin) ?? 0) + 1);
  const tags = [...new Set(items.flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b));
  const og = first ? image(first, base) : "";

  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">
<title>${esc(data.title)}</title><meta name="description" content="${esc(description)}">
<link rel="icon" href="/icon-192.png"><link rel="canonical" href="${esc(base)}"><link rel="stylesheet" href="/showcase.css">
<meta property="og:type" content="${note ? "article" : "website"}"><meta property="og:url" content="${esc(base)}">
<meta property="og:title" content="${esc(data.title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:site_name" content="Bookmarkio"><meta name="twitter:card" content="${og ? "summary_large_image" : "summary"}">
${og ? `<meta property="og:image" content="${esc(og)}">` : ""}${note ? "" : `<link rel="alternate" type="application/rss+xml" title="${esc(data.title)}" href="${esc(base)}/rss.xml">`}
<script src="/showcase.js" defer></script></head><body>`;

  const header = `<header class="hero"><p class="kicker">${note ? "Note" : data.kind === "source" ? `${esc(platform(items[0]?.plugin ?? ""))} collection` : "Tag"}</p>
<h1>${esc(data.title)}</h1>${data.description?.trim() ? `<p class="intro">${esc(data.description.trim())}</p>` : ""}
${note ? "" : `<div class="stats"><span>${items.length} ${items.length === 1 ? "item" : "items"}</span><a class="rss" href="${esc(base)}/rss.xml">RSS</a></div>`}</header>`;

  const body = note
    ? `<article class="prose">${markdown(data.markdown ?? "", data.items, base)}</article>`
    : `<div class="controls" hidden>
<input type="search" id="q" placeholder="Search ${items.length} items" aria-label="Search this collection" autocomplete="off">
<div class="row">${counts.size > 1 ? `<div class="pills" role="group" aria-label="Platform"><button type="button" aria-pressed="true" data-platform="">All</button>${[...counts].map(([p, n]) => `<button type="button" aria-pressed="false" data-platform="${esc(p)}">${esc(platform(p))} <span>${n}</span></button>`).join("")}</div>` : ""}
${tags.length ? `<select id="tag" aria-label="Tag"><option value="">All tags</option>${tags.map((t) => `<option value="${esc(t)}">#${esc(t)}</option>`).join("")}</select>` : ""}
<select id="sort" aria-label="Sort"><option value="new">Newest</option><option value="old">Oldest</option><option value="title">Title</option></select>
<div class="seg" role="group" aria-label="Layout"><button type="button" data-view="cards" aria-pressed="true">Cards</button><button type="button" data-view="list" aria-pressed="false">List</button></div></div>
<p class="count" aria-live="polite"></p></div>
<ol class="items cards">${items.map((i) => `<li data-platform="${esc(i.plugin)}" data-tags="${esc(JSON.stringify(i.tags))}" data-saved="${esc(i.savedAt)}" data-title="${esc((i.title || i.text).slice(0, 120))}">${card(i, base)}</li>`).join("\n")}</ol>
<p class="empty" hidden>Nothing matches.</p>`;

  return `${head}<main>${header}${body}</main><footer><span class="mark" aria-hidden="true"></span>Curated with Bookmarkio</footer></body></html>`;
}

// ---- A page opened from a share link or a published site: one page of a tree, with the way back up and the pages inside.
export type SharedCrumb = { title: string; icon?: string; href?: string };
export type SharedPageView = {
  title: string;
  icon?: string;
  crumbs: SharedCrumb[]; // from the shared top page down to this one's parent, each linked when the reader can open it
  children: SharedCrumb[];
  data: PublicData;
  base: string; // where this page's images are served
  canonical: string;
  access: string; // "View only", "Can edit"…
  description?: string; // for link previews; otherwise the start of the page
  edit?: string; // where an editor continues in the app
  published?: boolean;
};

const head = (title: string, description: string, canonical: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">
<link rel="icon" href="/icon-192.png">${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}<link rel="stylesheet" href="/showcase.css">
<meta property="og:type" content="article"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:site_name" content="Bookmarkio"></head><body class="shared">`;

const crumb = (c: SharedCrumb) => {
  const label = `${c.icon ? `<span class="ico" aria-hidden="true">${esc(c.icon)}</span>` : ""}<span class="t">${esc(c.title || "Untitled")}</span>`;
  return c.href ? `<a href="${esc(c.href)}">${label}</a>` : `<span>${label}</span>`;
};

export function renderSharedPage(view: SharedPageView): string {
  const { data } = view;
  const title = view.title || "Untitled";
  const description = view.description || clip((data.markdown ?? "").replace(/\[\[[^\]]*\]\]|\]\([^)]*\)|[#>*_`![\]]/g, "").replace(/\s+/g, " ").trim(), 200);
  const trail = [...view.crumbs, { title, icon: view.icon }];
  const bar = `<header class="sharebar"><nav class="crumbs" aria-label="Pages">${trail.map(crumb).join('<span class="sep" aria-hidden="true">/</span>')}</nav>
${view.access ? `<span class="access">${esc(view.access)}</span>` : ""}${view.edit ? `<a class="edit" href="${esc(view.edit)}">Edit in Bookmarkio</a>` : ""}</header>`;
  const body = markdown(data.markdown ?? "", data.items, view.base);
  const inside = view.children.length
    ? `<section class="subpages" aria-labelledby="inside"><h2 id="inside">Pages inside</h2><ul>${view.children.map((c) => `<li>${crumb({ ...c, icon: c.icon || "📄" })}</li>`).join("")}</ul></section>`
    : "";
  return `${head(title, description, view.canonical)}${bar}<main class="page">
<header class="hero">${view.icon ? `<p class="page-icon" aria-hidden="true">${esc(view.icon)}</p>` : ""}<h1>${esc(title)}</h1></header>
<article class="prose">${body || '<p class="blank">This page is empty.</p>'}</article>${inside}</main>
<footer><span class="mark" aria-hidden="true"></span>${view.published ? "Published" : "Shared"} with Bookmarkio</footer></body></html>`;
}

/** The page a reader sees for a link that is wrong, expired or switched off: what happened, and nothing about the page. */
export function renderNotice(title: string, message: string): string {
  return `${head(title, message, "")}<main class="notice"><span class="mark" aria-hidden="true"></span><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}
