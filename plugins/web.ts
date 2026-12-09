import { html, mediaSrc, type Plugin } from "../src/contracts";

import { importFile } from "./shared/bookmark-file";

import { socialMediaDetails } from "./shared/social-media";

export type Meta = { siteName: string; favicon?: string; screenshotPending?: boolean };

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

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
    return html`<article class="web-detail">
      ${site}
      ${picture && html`<a href="${b.url}" aria-label="Open ${b.title}">${picture}</a>`}
      ${title}
      ${(b.author || published) && html`<p class="meta web-facts">${b.author && html`<span>${b.author}</span>`}${published && html`<span>${published}</span>`}</p>`}
      ${description}
      ${b.attachments.filter(a => a.type === "video").map(a => html`<a href="${mediaSrc(a)}">Watch video</a>`)}
    </article>`;
  },
} satisfies Plugin;
