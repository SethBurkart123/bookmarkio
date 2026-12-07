import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = { name?: string; authorUrl?: string; handle: string };

type OEmbed = { title?: string; author_name?: string; author_url?: string; thumbnail_url?: string };

const PEN = /^\/([\w-]+)\/(?:pen|full|details)\/(\w+)/;

const fromPage = (page: LinkMeta, id: string, url: string, handle: string): Item => ({
  externalId: id,
  url,
  title: page.title,
  text: page.description ?? "",
  attachments: page.image ? [{ type: "image", url: page.image }] : [],
  meta: { handle } satisfies Meta,
});

/** A CodePen pen from its public oEmbed: title, author and thumbnail. Nothing to sign in to or sync. */
export default {
  id: "codepen",
  name: "CodePen",
  site: "https://codepen.io",
  async fromUrl(url, page) {
    const [, user = "", id] = url.hostname.replace(/^www\./, "") === "codepen.io" ? (url.pathname.match(PEN) ?? []) : [];
    if (!id) return;
    const href = `https://codepen.io/${user}/pen/${id}`;
    const o = await fetchPublic(`https://codepen.io/api/oembed?format=json&url=${encodeURIComponent(href)}`, {
      headers: { "User-Agent": "bookmarkest" },
      signal: AbortSignal.timeout(8_000),
    }).then((r) => (r.ok ? (r.json() as Promise<OEmbed>) : undefined)).catch(() => undefined);
    if (!o?.title) return fromPage(page, id, href, user);
    const thumb = o.thumbnail_url ?? page.image;
    return {
      externalId: id,
      url: href,
      title: o.title,
      text: page.description ?? "",
      author: o.author_name ?? user,
      attachments: thumb ? [{ type: "image", url: thumb }] : [],
      meta: { name: o.author_name, authorUrl: o.author_url, handle: user } satisfies Meta,
    };
  },
  css: `
.codepen > * + * { margin-top: 8px; }
.codepen-author { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.codepen-author > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.codepen-thumb { display: block; width: 320px; max-width: 100%; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body[data-view="detail"] .codepen-thumb { width: 100%; }
.plugin-body a.codepen-thumb img { width: 100%; height: 100%; max-height: none; object-fit: cover; }
`,
  render(b) {
    const m = b.meta as Meta;
    const thumb = b.attachments.find((a) => a.type === "image");
    return html`<article class="codepen">
      ${b.title && html`<b class="title" dir="auto">${b.title}</b>`}
      <header class="codepen-author">
        ${m.name && html`<span dir="auto">${m.name}</span>`}<span class="meta">@${m.handle}</span>
      </header>
      ${thumb && html`<a class="codepen-thumb" href="${b.url}" aria-label="Open on CodePen">
        <img src="${mediaSrc(thumb)}" alt="" width="640" height="360" loading="lazy" />
      </a>`}
    </article>`;
  },
} satisfies Plugin;
