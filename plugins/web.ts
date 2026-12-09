import { html, mediaSrc, type Plugin } from "../src/contracts";

import { importFile } from "./shared/bookmark-file";

import { socialMediaDetails, socialMediaUrl } from "./shared/social-media";

export type Meta = { siteName: string; favicon?: string; screenshotPending?: boolean };

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const play = html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3l14 9-14 9z" /></svg>`;

/** Any pasted link, as its page's own preview: site, title, description and image. Nothing to sign in to or sync. */
export default {
  id: "web",
  importFile,
  name: "Links",
  fromUrl(_url, page) {
    const { article, attachments = [] } = page.extractArticle?.() ?? {};
    if (page.isPdf) attachments.push({ type: "other", url: page.url });
    if (page.image && !attachments.some(a => a.url === page.image)) attachments.unshift({ type: "image", url: page.image });
    return {
      externalId: page.url,
      url: page.url,
      title: page.title,
      text: page.description ?? "",
      author: page.author,
      createdAt: page.publishedAt,
      article,
      attachments,
      meta: { siteName: page.siteName, favicon: page.favicon, screenshotPending: page.hasHtml && !attachments.length ? true : undefined } satisfies Meta,
    };
  },
  async enrich(b, screenshot) {
    const social = await socialMediaDetails(b);
    if (social) return social;
    if (b.meta.screenshotPending && !b.attachments.some(a => a.type === "image")) return screenshot();
  },
  css: `
.web-site { display: flex; align-items: center; gap: 8px; min-width: 0; }
.web-site > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body .web-site .web-icon { width: 16px; height: 16px; flex: none; border-radius: 4px; outline: none; object-fit: contain; }
.web-image { aspect-ratio: 1.91 / 1; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body .web-image img { height: 100%; }
.plugin-body .web-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 15px; font-weight: 500; }
.web-card .web-description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.web-card > * + * { margin-top: 8px; }
.web-detail > * + * { margin-top: 12px; }
.plugin-body[data-view="detail"] .web-title { display: block; font-size: 18px; font-weight: 600; }
.web-facts { display: flex; flex-wrap: wrap; gap: 0 12px; }
.web-detail > a { display: block; }
.web-video { position: relative; display: block; overflow: hidden; border-radius: 12px; }
.plugin-body img.web-poster { width: auto; max-width: 100%; max-height: 520px; margin: auto; outline: none; object-fit: contain; }
.web-video:not(:has(img)) { aspect-ratio: 16 / 9; }
.web-play { position: absolute; inset: 0; display: grid; place-items: center; width: 64px; height: 64px; margin: auto; border-radius: 9999px; color: #fff; background: rgb(0 0 0 / 0.65); }
.plugin-body .web-play .icon { width: 28px; height: 28px; margin-left: 3px; fill: currentColor; stroke: none; }
[aria-busy="true"] > .web-play { visibility: hidden; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const image = b.attachments.find((a) => a.type === "image");
    const site = html`<p class="meta web-site">
      ${m.favicon && html`<img class="web-icon" src="${m.favicon}" alt="" width="16" height="16" loading="lazy" />`}<span>${m.siteName}</span>
    </p>`;
    const picture = image && html`<div class="web-image"><img src="${mediaSrc(image)}" alt="" width="1200" height="628" loading="lazy" /></div>`;
    const title = html`<h3 class="web-title" dir="auto">${b.title}</h3>`;
    const description = b.text && html`<p class="web-description" dir="auto">${b.text}</p>`;
    if (view === "card") return html`<article class="web-card">${site}${title}${description}${picture}</article>`;
    const published = b.createdAt && day.format(new Date(b.createdAt));
    const facts = (b.author || published) && html`<p class="meta web-facts">${b.author && html`<span>${b.author}</span>`}${published && html`<span>${published}</span>`}</p>`;
    // A Facebook or Instagram video: its player, or the thumbnail that downloads and plays it. The caption is the title's own text, so it shows once.
    const url = URL.parse(b.url);
    const reel = url && socialMediaUrl(url) ? b.attachments.findIndex(a => a.type === "video") : -1;
    if (reel >= 0) {
      const video = b.attachments[reel]!;
      const poster = image && mediaSrc(image);
      const repeats = b.title && b.text && (b.text.includes(b.title) || b.title.includes(b.text.split("\n")[0]!));
      return html`<article class="web-detail">
        ${site}
        ${video.path
          ? html`<video class="web-video" src="${mediaSrc(video)}" poster="${poster}" controls preload="none"></video>`
          : html`<a class="web-video" href="${b.url}" data-play="${reel}" aria-label="Download and play video">
            ${poster && html`<img class="web-poster" src="${poster}" alt="" width="1200" height="628" loading="lazy" />`}<span class="web-play">${play}</span>
          </a>`}
        ${facts}
        ${!repeats && title}
        ${b.text && html`<p class="text" dir="auto">${b.text}</p>`}
      </article>`;
    }
    return html`<article class="web-detail">
      ${site}
      ${picture && html`<a href="${b.url}" aria-label="Open ${b.title}">${picture}</a>`}
      ${title}
      ${facts}
      ${description}
      ${b.attachments.filter(a => a.type === "video").map(a => html`<a href="${mediaSrc(a)}">Watch video</a>`)}
    </article>`;
  },
} satisfies Plugin;
