import { html, mediaSrc, type Plugin } from "../src/contracts";

import { importFile } from "./shared/bookmark-file";

import { socialMediaDetails, socialMediaUrl } from "./shared/social-media";
import { placeCss, placeView } from "./shared/place";
import { verified, verifiedCss } from "./shared/verified";

export type Meta = { siteName: string; favicon?: string; screenshotPending?: boolean; authorAvatar?: string; authorHandle?: string; authorVerified?: boolean };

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
  previewDetails: socialMediaDetails,
  async enrich(b, screenshot) {
    const social = await socialMediaDetails(b);
    if (social) return social;
    if (b.meta.screenshotPending && !b.attachments.some(a => a.type === "image")) return screenshot();
  },
  css: `${verifiedCss}${placeCss}
.web-site { display: flex; align-items: center; gap: 8px; min-width: 0; }
.web-site > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body .web-site .web-icon { width: 16px; height: 16px; flex: none; border-radius: 4px; outline: none; object-fit: contain; }
.web-image { aspect-ratio: 1.91 / 1; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body .web-image img { height: 100%; }
.web-map { position: relative; }
.web-map::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 18px;
  height: 18px;
  border: 2px solid white;
  border-radius: 50% 50% 50% 0;
  background: #c5221f;
  box-shadow: 0 2px 5px #0005;
  transform-origin: bottom left;
  transform: translateY(-100%) rotate(-45deg);
  pointer-events: none;
}
.plugin-body .web-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 15px; font-weight: 500; }
.web-card .web-description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.web-card > * + * { margin-top: 8px; }
.web-detail > * + * { margin-top: 12px; }
.plugin-body[data-view="detail"] .web-title { display: block; font-size: 18px; font-weight: 600; }
.web-facts { display: flex; flex-wrap: wrap; gap: 0 12px; }
.web-by { display: flex; align-items: center; gap: 10px; min-width: 0; }
.web-who { display: flex; flex-direction: column; min-width: 0; }
.web-by b, .web-by .meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plugin-body .web-by span.avatar { display: grid; place-items: center; color: var(--muted-foreground); font-weight: 600; text-transform: uppercase; }
.web-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.web-by b { font-weight: 600; }
.plugin-body .web-by .icon { color: var(--muted-foreground); }
.web-detail > a { display: block; }
.web-video { position: relative; display: block; overflow: hidden; border-radius: 12px; }
.web-video:not(video) { width: fit-content; max-width: 100%; }
.plugin-body img.web-poster { width: auto; max-width: 100%; max-height: 520px; outline: none; }
.web-video:not(video):not(:has(img)) { width: 100%; aspect-ratio: 16 / 9; }
.web-play { position: absolute; inset: 0; display: grid; place-items: center; width: 64px; height: 64px; margin: auto; border-radius: 9999px; color: #fff; background: rgb(0 0 0 / 0.65); }
.plugin-body .web-play .icon { width: 28px; height: 28px; margin-left: 3px; fill: currentColor; stroke: none; }
[aria-busy="true"] > .web-play { visibility: hidden; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const image = b.attachments.find((a) => a.type === "image");
    const url = URL.parse(b.url);
    // A Facebook or Instagram video: its player, or the thumbnail that downloads and plays it.
    const reel = url && socialMediaUrl(url) ? b.attachments.findIndex(a => a.type === "video") : -1;
    const site = html`<p class="meta web-site">
      ${m.favicon && html`<img class="web-icon" src="${m.favicon}" alt="" width="16" height="16" loading="lazy" />`}<span>${m.siteName}</span>
    </p>`;
    const picture = image && html`<div class="${image.url === b.meta.mapImage ? "web-image web-map" : "web-image"}"><img src="${mediaSrc(image)}" alt="" width="1200" height="628" loading="lazy" /></div>`;
    // Older saves have the handle in the name, as "Name (handle)".
    const legacy = /^(.+?)\s*\(([\w.]+)\)$/.exec(b.author ?? "");
    const name = legacy?.[1] ?? b.author;
    const handle = (m.authorHandle ?? legacy?.[2])?.replace(/^@/, "");
    const by = name && (reel >= 0 || m.authorAvatar || handle || m.authorVerified) && html`<p class="web-by">
      ${m.authorAvatar ? html`<img class="avatar" src="${m.authorAvatar}" alt="" width="36" height="36" loading="lazy" />` : html`<span class="avatar">${[...name][0]}</span>`}
      <span class="web-who"><span class="web-name"><b dir="auto">${name}</b>${m.authorVerified && verified}</span>${handle && html`<span class="meta">@${handle}</span>`}</span>
    </p>`;
    const title = html`<h3 class="web-title" dir="auto">${b.title}</h3>`;
    const description = b.text && html`<p class="web-description" dir="auto">${b.text}</p>`;
    const website = typeof b.meta.placeWebsite === "string" ? URL.parse(b.meta.placeWebsite) : null;
    const photo = b.attachments.find(a => a.type === "image" && a !== image && a.url === b.meta.placePhoto);
    const poster = image && html`<img class="web-poster" src="${mediaSrc(image)}" alt="" width="1200" height="628" loading="lazy" />`;
    const playing = html`<span class="web-play">${play}</span>`;
    // The caption is the title's own text on Facebook, so it shows once.
    const repeats = b.title && b.text && (b.text.includes(b.title) || b.title.includes(b.text.split("\n")[0]!));
    if (view === "card") {
      return reel >= 0
        ? html`<article class="web-card">${by || site}${!repeats && title}${description}<div class="web-video" data-play="">${poster}${playing}</div></article>`
        : html`<article class="web-card">${site}${by}${title}${description}${picture}</article>`;
    }
    const published = b.createdAt && day.format(new Date(b.createdAt));
    const facts = ((!by && b.author) || published) && html`<p class="meta web-facts">${!by && b.author && html`<span>${b.author}</span>`}${published && html`<span>${published}</span>`}</p>`;
    if (reel >= 0) {
      const video = b.attachments[reel]!;
      return html`<article class="web-detail">
        ${by || site}
        ${video.path
          ? html`<video class="web-video" src="${mediaSrc(video)}" poster="${image && mediaSrc(image)}" controls preload="metadata"></video>`
          : html`<a class="web-video" href="${b.url}" data-play="${reel}" aria-label="Download and play video">${poster}${playing}</a>`}
        ${facts}
        ${!repeats && title}
        ${b.text && html`<p class="text" dir="auto">${b.text}</p>`}
      </article>`;
    }
    return placeView(b) ?? html`<article class="web-detail">
      ${!b.meta.place && !b.meta.mapImage && site}
      ${by}
      ${picture && html`<a href="${b.url}" aria-label="Open ${b.title}">${picture}</a>`}
      ${title}
      ${facts}
      ${description}
      ${website && /^https?:$/.test(website.protocol) && html`<a href="${website.href}">${website.hostname.replace(/^www\./, "")}</a>`}
      ${photo && html`<img src="${mediaSrc(photo)}" alt="${b.title}" loading="lazy" />`}
      ${b.attachments.filter(a => a.type === "video").map(a => html`<a href="${mediaSrc(a)}">Watch video</a>`)}
    </article>`;
  },
} satisfies Plugin;
