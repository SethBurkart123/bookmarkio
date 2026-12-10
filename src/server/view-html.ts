import {
  Html,
  html,
  iconSvg,
  mediaSrc,
  type Bookmark,
  type MediaItem,
  type MetricItem,
  type SerializedBlock,
  type SerializedCommentNode,
  type SerializedView,
  type TextRun,
} from "../contracts";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const verifiedBadge = html`<svg class="verified" viewBox="0 0 24 24" role="img" aria-label="Verified"><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" /><path d="m8.5 12.25 2.5 2.5 4.75-5" /></svg>`;

function formatSize(n: number) {
  return n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;
}

function safeHref(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/")) return url;
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:" || parsed.protocol === "tel:")
    ? parsed.href
    : undefined;
}

function renderRuns(content: string | TextRun[]): Html {
  if (typeof content === "string") return html`${content}`;
  return html`${content.map((run) => {
    if (typeof run === "string") return run;
    let inner: Html = html`${run.text}`;
    if (run.code) inner = html`<code>${inner}</code>`;
    if (run.bold) inner = html`<b>${inner}</b>`;
    if (run.italic) inner = html`<em>${inner}</em>`;
    const href = safeHref(run.url);
    if (href) return html`<a href="${href}">${inner}</a>`;
    if (run.tone === "muted") return html`<span class="meta">${inner}</span>`;
    return inner;
  })}`;
}

function renderTime(iso?: string): Html | false {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return html`<time class="meta">${iso}</time>`;
  return html`<time class="meta" datetime="${iso}">${day.format(new Date(ms))}</time>`;
}

function renderMetric(m: MetricItem, mode: "card" | "detail"): Html {
  const toneClass = m.tone && m.tone !== "default" ? ` bmk-tone-${m.tone}` : "";
  const activeClass = m.active ? " bmk-active" : "";
  const formatted = typeof m.value === "number" ? (mode === "detail" ? full.format(m.value) : compact.format(m.value)) : m.value;
  const tip = m.title ?? (typeof m.value === "number" ? `${full.format(m.value)}${m.label ? ` ${m.label}` : ""}` : m.label);
  const dot = m.dot && /^[0-9a-f]{6}$/i.test(m.dot)
    ? html`<svg class="bmk-dot" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.5" fill="#${m.dot}" /></svg>`
    : false;
  const inner = html`${m.avatar && html`<img class="avatar bmk-metric-avatar" src="${m.avatar}" alt="" width="16" height="16" loading="lazy" />`}${dot}${m.icon && iconSvg(m.icon, m.label)}${formatted != null && formatted !== "" && html`<b>${formatted}</b>`}${!formatted && m.label && html`${m.label}`}${m.time && renderTime(m.time)}`;
  const href = safeHref(m.url);
  if (href) return html`<a class="bmk-metric${toneClass}${activeClass}" href="${href}" title="${tip}">${inner}</a>`;
  return html`<span class="bmk-metric${toneClass}${activeClass}" title="${tip}">${inner}</span>`;
}

function renderMediaItem(item: MediaItem, mode: "card" | "detail"): Html {
  const w = item.width;
  const h = item.height;
  if (item.type === "audio" && item.src) {
    return html`<audio class="bmk-audio" src="${item.src}" controls preload="none"></audio>`;
  }
  if (item.type === "video" && item.src && item.playAttachment === undefined) {
    return html`<div class="bmk-media-cell${item.portrait ? " bmk-portrait" : ""}"><video src="${item.src}" ${item.poster && html`poster="${item.poster}"`} ${w && html`width="${w}"`} ${h && html`height="${h}"`} controls preload="metadata" ${item.loop && html`loop`} ${item.muted && html`muted`}></video></div>`;
  }
  const src = item.type === "video" ? item.poster : item.src;
  const playAttr = item.playAttachment !== undefined ? html` data-play="${item.playAttachment}"` : false;
  const img = src && html`<img src="${src}" alt="${item.alt ?? ""}" ${w && html`width="${w}"`} ${h && html`height="${h}"`} loading="lazy" />`;
  const overlay = html`${item.type === "video" && html`<span class="bmk-play">${iconSvg("play", "Play")}</span>`}${item.badge && html`<span class="bmk-badge">${item.badge}</span>`}`;
  const cls = `bmk-media-cell${item.paper ? " bmk-paper" : ""}${item.portrait ? " bmk-portrait" : ""}${item.fit === "contain" ? " bmk-contain" : ""}`;
  if (item.playAttachment !== undefined) {
    const href = safeHref(item.url);
    if (href) return html`<a class="${cls}" href="${href}"${playAttr}>${img}${overlay}</a>`;
    return html`<div class="${cls}"${playAttr}>${img}${overlay}</div>`;
  }
  const href = safeHref(item.url);
  const body = href && mode === "detail"
    ? html`<a class="${cls}" href="${href}">${img}${overlay}</a>`
    : html`<div class="${cls}">${img}${overlay}</div>`;
  return item.caption ? html`<figure class="bmk-figure">${body}<figcaption class="meta">${item.caption}</figcaption></figure>` : body;
}

const SHOWN = [8, 3, 3];
const MORE = 10;
const circle = (cls: string, bar = "") =>
  html`<svg class="${cls}" width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" /><path d="M4.5 8h7${bar}" /></svg>`;
const minus = circle("thread-minus");
const plus = circle("thread-plus", "M8 4.5v7");
const moreLabel = (n: number, depth: number) => `${n} more ${depth ? (n === 1 ? "reply" : "replies") : n === 1 ? "comment" : "comments"}`;

function renderComments(items: SerializedCommentNode[], bookmark: Bookmark, mode: "card" | "detail"): Html {
  const list = (nodes: SerializedCommentNode[], depth: number, shown = SHOWN[depth] ?? MORE, hidden = false): Html => html`<div class="thread-list"${hidden && html` hidden`}>
    ${nodes.slice(0, shown).map((c) => node(c, depth))}
    ${nodes.length > shown && html`<div class="thread-more"><button type="button" class="thread-toggle" aria-expanded="false">${plus}<span>${moreLabel(nodes.length - shown, depth)}</span></button>${list(nodes.slice(shown), depth, MORE, true)}</div>`}
  </div>`;
  const node = (c: SerializedCommentNode, depth: number): Html => {
    const kids = c.replies ?? [];
    const open = depth + 1 < SHOWN.length;
    const authorHref = safeHref(c.authorUrl);
    const timeHref = safeHref(c.timeUrl);
    return html`<div class="thread-comment">
      ${c.avatar ? html`<img class="thread-avatar" src="${c.avatar}" alt="" width="24" height="24" loading="lazy" />` : html`<span class="thread-avatar" aria-hidden="true">${c.author[0] ?? ""}</span>`}
      <div class="thread-body">
        <p class="meta">
          ${authorHref ? html`<a href="${authorHref}">${c.author}</a>` : html`<b>${c.author}</b>`}
          ${c.badge && html`<span class="bmk-chip">${c.badge}</span>`}
          ${c.score != null && html`<span>${typeof c.score === "number" ? full.format(c.score) : c.score}</span>`}
          ${c.time && (timeHref ? html`<a href="${timeHref}">${renderTime(c.time)}</a>` : renderTime(c.time))}
        </p>
        ${c.text && html`<p class="text" dir="auto">${renderRuns(c.text)}</p>`}
        ${c.html && html`<div class="reader-body" dir="auto">${new Html(c.html)}</div>`}
        ${c.blocks?.map((b) => renderBlock(b, bookmark, mode))}
      </div>
      ${kids.length > 0 && html`<div class="thread-branch"><button type="button" class="thread-toggle" aria-expanded="${String(open)}" aria-label="Toggle ${kids.length} ${kids.length === 1 ? "reply" : "replies"}">${minus}${plus}<span>${moreLabel(kids.length, 1)}</span></button>${list(kids, depth + 1, SHOWN[depth + 1] ?? MORE, !open)}</div>`}
    </div>`;
  };
  return list(items, 0);
}

function renderBlock(block: SerializedBlock, bookmark: Bookmark, mode: "card" | "detail"): Html {
  switch (block.kind) {
    case "custom":
      return new Html(block.html);
    case "context": {
      const href = safeHref(block.url);
      return html`<p class="bmk-context meta">${block.icon && iconSvg(block.icon)}${href ? html`<a href="${href}">${block.text}</a>` : html`<span dir="auto">${block.text}</span>`}</p>`;
    }
    case "header": {
      const a = block.author;
      const authorHref = safeHref(a?.url);
      const timeHref = safeHref(block.timeUrl);
      const timeEl = block.time && (timeHref ? html`<a class="bmk-time meta" href="${timeHref}">${renderTime(block.time)}</a>` : html`<span class="bmk-time">${renderTime(block.time)}</span>`);
      if (a) {
        const avatar = a.avatar
          ? html`<img class="avatar" src="${a.avatar}" alt="" width="36" height="36" loading="lazy" />`
          : html`<span class="avatar bmk-avatar-initial" aria-hidden="true">${[...a.name][0] ?? ""}</span>`;
        const identity = html`<span class="bmk-name"><b dir="auto">${a.name}</b>${a.verified && verifiedBadge}</span>${a.handle && html`<span class="meta">${a.handle.startsWith("@") ? a.handle : `@${a.handle}`}</span>`}${block.subtitle && html`<span class="meta">${block.subtitle}</span>`}`;
        return html`<header class="bmk-header">${avatar}<div class="bmk-who">${authorHref ? html`<a class="bmk-author-link" href="${authorHref}">${identity}</a>` : identity}</div>${block.badge && html`<span class="bmk-chip">${block.badge}</span>`}${timeEl}</header>`;
      }
      return html`<header class="bmk-header bmk-site-header">
        ${block.icon && html`<span class="bmk-head-icon${block.iconTone ? ` bmk-tone-${block.iconTone}` : ""}">${iconSvg(block.icon)}</span>`}
        ${block.site?.icon && html`<img class="bmk-site-icon web-icon" src="${block.site.icon}" alt="" width="16" height="16" loading="lazy" />`}
        ${block.site?.name && html`<span class="meta">${block.site.name}</span>`}
        ${block.subtitle && html`<span class="meta">${block.subtitle}</span>`}
        ${block.badge && html`<span class="bmk-chip">${block.badge}</span>`}
        ${timeEl}
      </header>`;
    }
    case "title": {
      const href = safeHref(block.url);
      const suffixHref = safeHref(block.suffixUrl);
      const toneClass = block.tone === "muted" ? " bmk-tone-muted" : "";
      return html`<h3 class="bmk-title${toneClass}" dir="auto">${href && mode === "detail" ? html`<a href="${href}">${block.text}</a>` : block.text}${block.suffix && (suffixHref ? html` <a class="bmk-title-suffix" href="${suffixHref}">${block.suffix}</a>` : html` <small class="bmk-title-suffix">${block.suffix}</small>`)}${block.chips?.map((c) => html` <span class="bmk-chip">${c.label}</span>`)}</h3>`;
    }
    case "text": {
      const cls = `text${block.tone === "muted" ? " meta" : ""}${block.italic ? " bmk-italic" : ""}${block.clamp ? ` bmk-clamp-${Math.min(block.clamp, 8)}` : ""}`;
      return html`<p class="${cls}" dir="auto"${block.lang && html` lang="${block.lang}"`}>${renderRuns(block.content)}</p>`;
    }
    case "article":
      return html`<div class="reader-body" dir="auto">${new Html(block.html)}</div>`;
    case "code":
      return html`<pre class="bmk-code${block.compact ? " bmk-code-compact" : ""}${block.wrap ? " bmk-code-wrap" : ""}"><code>${block.code}</code></pre>`;
    case "chips":
      if (!block.items.length) return html``;
      return html`<div class="bmk-chips${block.singleLine ? " bmk-chips-line" : ""}">${block.items.map((c) => {
        const dot = c.color && /^[0-9a-f]{6}$/i.test(c.color)
          ? html`<svg class="bmk-dot" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.5" fill="#${c.color}" /></svg>`
          : false;
        const inner = html`${dot}${c.label}`;
        const href = safeHref(c.url);
        const cls = `bmk-chip${c.mono ? " bmk-chip-mono" : ""}${c.tone ? ` bmk-tone-${c.tone}` : ""}`;
        return href ? html`<a class="${cls}" href="${href}">${inner}</a>` : html`<span class="${cls}">${inner}</span>`;
      })}</div>`;
    case "media": {
      if (!block.items.length) return html``;
      if (block.layout === "hero" && block.items[0]?.src) {
        const first = block.items[0];
        return html`<div class="bmk-hero"><img src="${first.src}" alt="${first.alt ?? ""}" loading="lazy" />${block.heroTitle && html`<h3 class="bmk-hero-title" dir="auto">${block.heroTitle}</h3>`}</div>`;
      }
      const cls = block.layout === "gallery"
        ? "bmk-gallery"
        : block.items.length > 1
          ? `media bmk-media-n${Math.min(block.items.length, 4)}`
          : "bmk-media-single";
      const grid = html`<div class="${cls}">${block.items.map((m) => renderMediaItem(m, mode))}</div>`;
      return block.spoiler ? html`<details class="bmk-spoiler"><summary>${block.spoiler}</summary>${grid}</details>` : grid;
    }
    case "link-card": {
      const href = safeHref(block.url);
      const inner = html`${block.image && html`<img src="${block.image}" alt="" loading="lazy" />`}<span class="bmk-link-card-body">${block.domain && html`<span class="meta">${block.domain}</span>`}<b dir="auto">${block.title}</b>${block.description && html`<span class="meta" dir="auto">${block.description}</span>`}</span>`;
      return href ? html`<a class="bmk-link-card${block.compact ? " bmk-link-card-compact" : ""}" href="${href}">${inner}</a>` : html`<div class="bmk-link-card">${inner}</div>`;
    }
    case "quote":
      return html`<div class="quote">${renderViewToHtml(block.view, bookmark, mode)}</div>`;
    case "poll":
      return html`<div class="bmk-poll"><ul>${block.options.map((o) => html`<li class="${o.winner ? "bmk-poll-winner" : ""}"><span>${o.label}</span>${o.percent != null ? html`<b>${o.percent}%</b><progress max="100" value="${o.percent}">${o.percent}%</progress>` : o.votes != null && html`<b>${full.format(o.votes)}</b>`}</li>`)}</ul>${block.footer && html`<p class="meta">${block.footer}</p>`}</div>`;
    case "facts":
      if (!block.items.length) return html``;
      return html`<ul class="bmk-facts">${block.items.map((f) => {
        const href = safeHref(f.url);
        return html`<li>${f.icon && iconSvg(f.icon)}<span class="bmk-fact-label">${href ? html`<a href="${href}">${f.label}</a>` : f.label}</span>${f.value && html`<span class="meta">${f.value}</span>`}${f.copy && html`<button type="button" class="bmk-copy" data-copy="${f.copy}" aria-label="Copy">${iconSvg("copy")}</button>`}</li>`;
      })}</ul>`;
    case "metrics":
      if (!block.items.length) return html``;
      return html`<footer class="metrics">${block.items.map((m) => renderMetric(m, mode))}</footer>`;
    case "thread":
      return html`<ol class="bmk-thread">${block.posts.map((p, i) => html`<li class="${i === block.activeIndex ? "bmk-thread-active" : ""}">${renderViewToHtml(p, bookmark, mode)}</li>`)}</ol>`;
    case "comments":
      if (!block.items.length) return html``;
      return html`<section class="bmk-comments">${block.title && html`<h4>${block.title}</h4>`}${renderComments(block.items, bookmark, mode)}</section>`;
    case "file": {
      const a = bookmark.attachments[block.attachment];
      const preview = block.preview !== undefined ? bookmark.attachments[block.preview] : undefined;
      if (!a) return html``;
      const src = mediaSrc(a);
      const poster = preview && mediaSrc(preview);
      const ext = block.name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toUpperCase() ?? "FILE";
      const label = html`<div><h3 class="bmk-title" dir="auto">${block.name}</h3><p class="meta">${formatSize(block.bytes)}</p></div>`;
      const video = a.type === "video" && html`<video src="${src}" ${poster && html`poster="${poster}"`} controls preload="metadata"></video>`;
      if (mode === "card") {
        if (a.type === "image") return html`<img src="${src}" alt="${block.name}" loading="lazy" />`;
        const media = video || (poster ? html`<img src="${poster}" ${block.previewSize && html`width="${block.previewSize[0]}" height="${block.previewSize[1]}"`} alt="" loading="lazy" />` : block.excerpt && html`<pre class="bmk-code" dir="auto">${block.excerpt}</pre>`);
        return media ? html`<div class="bmk-file-card">${media}${label}</div>` : html`<div class="bmk-file-tile"><span class="bmk-file-icon">${iconSvg("file")}<b>${ext}</b></span>${label}</div>`;
      }
      const body = a.type === "image"
        ? html`<img src="${src}" alt="${block.name}" />`
        : video || (block.mime.startsWith("audio/") ? html`<audio src="${src}" controls preload="metadata"></audio>`
          : block.mime === "application/pdf" || ext === "PDF" ? html`<iframe class="bmk-pdf" src="${src}" title="${block.name}"></iframe>`
          : poster ? html`<img src="${poster}" ${block.previewSize && html`width="${block.previewSize[0]}" height="${block.previewSize[1]}"`} alt="" />`
          : block.excerpt && html`<pre class="bmk-code bmk-code-wrap" dir="auto">${block.excerpt}</pre>`);
      return html`<div class="bmk-file-detail">${label}${body}</div>`;
    }
    case "actions":
      if (!block.items.length) return html``;
      return html`<div class="bmk-actions">${block.items.map((a) => {
        if (a.action === "link") {
          const href = safeHref(a.url);
          return href ? html`<a class="bmk-action${a.primary ? " bmk-action-primary" : ""}" href="${href}">${a.icon && iconSvg(a.icon)}${a.label}</a>` : false;
        }
        if (a.action === "copy") {
          return html`<button type="button" class="bmk-action" data-copy="${a.value ?? ""}">${a.icon && iconSvg(a.icon)}${a.label}</button>`;
        }
        return html`<button type="button" data-action="${a.action}">${a.icon && iconSvg(a.icon)}${a.label}</button>`;
      })}</div>`;
    case "disclosure":
      return html`<details class="bmk-disclosure"${block.open && html` open`}><summary>${block.summary}</summary>${block.blocks.map((b) => renderBlock(b, bookmark, mode))}</details>`;
  }
}

export function renderViewToHtml(view: SerializedView, bookmark: Bookmark, mode: "card" | "detail"): Html {
  const layoutClass = view.layout === "media-aside" ? " bmk-media-aside" : "";
  return html`<article class="bmk-view${layoutClass}">${view.blocks.map((b) => renderBlock(b, bookmark, mode))}</article>`;
}
