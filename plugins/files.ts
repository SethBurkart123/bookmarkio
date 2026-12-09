import { type Attachment, html, mediaSrc, type Plugin } from "../src/contracts";

export type Meta = { name: string; type: string; bytes: number; preview?: [number, number] | false };

const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);
const ICON = html`<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;

/** Files the user uploads (POST /api/files, MCP add_file). The server makes the bookmarks; this only shows them. */
export default {
  id: "files",
  name: "Files",
  // A drawn first page or frame (macOS QuickLook) for all but pictures, audio (it draws only a generic note) and text (the card shows its lines).
  async enrich(b, screenshot) {
    const m = b.meta as Meta;
    if (m.preview === undefined && b.attachments[0]!.type !== "image" && !m.type.startsWith("audio/") && !b.text) return screenshot();
  },
  css: `
.files-tile { display: flex; align-items: center; gap: 12px; min-width: 0; }
.files-icon { position: relative; display: grid; place-items: center; flex: none; width: 48px; height: 56px; border-radius: 8px; background: var(--muted); color: var(--muted-foreground); }
.files-icon b { position: absolute; bottom: 6px; font-size: 9px; font-weight: 700; letter-spacing: 0.04em; color: var(--foreground); }
.files-icon svg { margin-top: -10px; }
.files-tile > div { min-width: 0; flex: 1; }
.plugin-body article > * + * { margin-top: 12px; }
.plugin-body .files-card img { object-position: top; }
.plugin-body .files-excerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 8; overflow: hidden; white-space: pre-wrap; }
.plugin-body .files-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 15px; font-weight: 500; }
.files-pdf { display: block; width: 100%; height: 75vh; border: 0; border-radius: 12px; background: var(--muted); }
.files-text { white-space: pre-wrap; font-size: 14px; }
.plugin-body audio { width: 100%; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const [a, preview] = b.attachments as [Attachment, Attachment?];
    const src = mediaSrc(a);
    const ext = m.name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toUpperCase() ?? "FILE";
    const label = html`<div><h3 class="files-name" dir="auto">${m.name}</h3><p class="meta">${size(m.bytes)}</p></div>`;
    const [width, height] = m.preview || [];
    const poster = preview && mediaSrc(preview);
    const video = a.type === "video" && html`<video src="${src}" ${poster && html`poster="${poster}"`} controls preload="metadata"></video>`;
    if (view === "card") {
      if (a.type === "image") return html`<article><img src="${src}" alt="${m.name}" loading="lazy" /></article>`;
      const media = video || (poster ? html`<img src="${poster}" width="${width}" height="${height}" alt="" loading="lazy" />` : b.text && html`<pre class="files-excerpt" dir="auto">${b.text.slice(0, 1000)}</pre>`);
      return media ? html`<article class="files-card">${media}${label}</article>` : html`<article><div class="files-tile"><span class="files-icon">${ICON}<b>${ext}</b></span>${label}</div></article>`;
    }
    const body =
      a.type === "image" ? html`<img src="${src}" alt="${m.name}" />`
      : video || (m.type.startsWith("audio/") ? html`<audio src="${src}" controls preload="metadata"></audio>`
      : m.type === "application/pdf" || ext === "PDF" ? html`<iframe class="files-pdf" src="${src}" title="${m.name}"></iframe>`
      : poster ? html`<img src="${poster}" width="${width}" height="${height}" alt="" />`
      : b.text && html`<pre class="files-text" dir="auto">${b.text}</pre>`);
    return html`<article>${label}${body}</article>`;
  },
} satisfies Plugin;
