import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = { authorUrl?: string; width?: number; height?: number; license?: string };

type OEmbed = { title?: string; author_name?: string; author_url?: string; url?: string; width?: number | string; height?: number | string; license?: string; web_page?: string };

const PHOTO = /^\/photos\/[^/]+\/(\d+)/;

const fromPage = (page: LinkMeta): Item => ({
  externalId: page.url,
  url: page.url,
  title: page.title,
  text: page.description ?? "",
  attachments: page.image ? [{ type: "image", url: page.image }] : [],
  meta: {} satisfies Meta,
});

/** A Flickr photo from its public oEmbed: the photo, title, photographer and licence. */
export default {
  id: "flickr",
  name: "Flickr",
  site: "https://www.flickr.com",
  async fromUrl(url, page) {
    const host = url.hostname.replace(/^(www|m)\./, "");
    const id = host === "flickr.com" ? url.pathname.match(PHOTO)?.[1] : undefined;
    if (!id && !(host === "flic.kr" && /^\/p\/\w+/.test(url.pathname))) return;
    const o = await fetchPublic(`https://www.flickr.com/services/oembed/?format=json&url=${encodeURIComponent(url.href)}`, {
      headers: { "User-Agent": "bookmarkest" },
      signal: AbortSignal.timeout(8_000),
    }).then((r) => (r.ok ? (r.json() as Promise<OEmbed>) : undefined), () => undefined);
    const photoId = id ?? o?.web_page?.match(/\/photos\/[^/]+\/(\d+)/)?.[1];
    if (!o?.url || !photoId) return fromPage(page);
    const width = Number(o.width) || undefined;
    const height = Number(o.height) || undefined;
    return {
      externalId: photoId,
      url: o.web_page ?? `https://www.flickr.com${url.pathname}`,
      title: o.title,
      text: o.title ?? "",
      author: o.author_name,
      attachments: [{ type: "image", url: o.url }],
      meta: { authorUrl: o.author_url, width, height, license: o.license } satisfies Meta,
    };
  },
  css: `
.flickr > * + * { margin-top: 8px; }
.flickr-photo { display: block; overflow: hidden; border-radius: 8px; background: var(--muted); }
.plugin-body[data-view="card"] .flickr-photo { max-width: 320px; }
.plugin-body a.flickr-photo img { width: 100%; height: 100%; max-height: none; object-fit: cover; }
.flickr-by { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.flickr-by > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
`,
  render(b) {
    const m = b.meta as Meta;
    const photo = b.attachments.find((a) => a.type === "image");
    return html`<article class="flickr">
      ${photo && html`<a class="flickr-photo" href="${b.url}" aria-label="Open on Flickr" style="aspect-ratio: ${m.width && m.height ? `${m.width} / ${m.height}` : "4 / 3"}">
        <img src="${mediaSrc(photo)}" alt="${b.title ?? ""}" loading="lazy" />
      </a>`}
      ${b.title && html`<b class="text" dir="auto">${b.title}</b>`}
      <p class="flickr-by">
        ${b.author && (m.authorUrl ? html`<a href="${m.authorUrl}">${b.author}</a>` : html`<span>${b.author}</span>`)}
        ${m.license && html`<span class="meta" title="${m.license}">${m.license}</span>`}
      </p>
    </article>`;
  },
} satisfies Plugin;
