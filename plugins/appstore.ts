import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  seller: string;
  genre?: string;
  price?: string; // "Free", "$4.99"
  rating?: number; // average, 0–5
  ratings?: number; // how many
  version?: string;
  updatedAt?: string; // the current version's release
  description: string;
};

type App = {
  trackName: string;
  sellerName?: string;
  artworkUrl512?: string;
  formattedPrice?: string;
  averageUserRating?: number;
  userRatingCount?: number;
  primaryGenreName?: string;
  screenshotUrls?: string[];
  ipadScreenshotUrls?: string[];
  appletvScreenshotUrls?: string[];
  description?: string;
  version?: string;
  releaseDate?: string;
  currentVersionReleaseDate?: string;
};

// apps.apple.com/<cc>/app/<slug>/id<digits>; the country and slug may be missing.
const LINK = /^\/(?:([a-z]{2})\/)?app\/(?:[^/]+\/)?id(\d+)\/?$/;

export function parse(a: App, id: string, url: string): Item {
  const meta: Meta = {
    seller: a.sellerName ?? "",
    genre: a.primaryGenreName,
    price: a.formattedPrice,
    rating: a.averageUserRating,
    ratings: a.userRatingCount,
    version: a.version,
    updatedAt: a.currentVersionReleaseDate,
    description: a.description ?? "",
  };
  const shots = new Set([...(a.screenshotUrls ?? []), ...(a.ipadScreenshotUrls ?? []), ...(a.appletvScreenshotUrls ?? [])]);
  return {
    externalId: id,
    url,
    title: a.trackName,
    author: a.sellerName,
    createdAt: a.releaseDate,
    text: [a.trackName, meta.seller, meta.description].join("\n"),
    attachments: [a.artworkUrl512, ...shots].filter((u) => u !== undefined).map((u) => ({ type: "image", url: u })),
    meta,
  };
}

const fallback = (id: string, url: string, page: LinkMeta): Item => ({
  externalId: id,
  url,
  title: page.title,
  text: page.description ?? "",
  attachments: page.image ? [{ type: "image", url: page.image }] : [],
  meta: { seller: "", description: page.description ?? "" } satisfies Meta,
});

const count = new Intl.NumberFormat(undefined, { notation: "compact" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
// Screenshot URLs end in their size, e.g. ".../392x696bb.png".
const size = (u: string) => u.match(/\/(\d+)x(\d+)\w*\.\w+$/)?.slice(1) ?? ["392", "696"];

const STAR = "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z";
const ICONS = {
  price: ["M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z", "M7.5 8a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z"],
  version: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const stars = (r: number) =>
  html`<span class="appstore-stars" role="img" aria-label="${r.toFixed(1)} of 5">${[1, 2, 3, 4, 5].map((i) => html`<svg class="icon${i <= Math.round(r) ? " on" : ""}" viewBox="0 0 24 24"><path d="${STAR}" /></svg>`)}</span>`;

/** App Store apps, read from Apple's public iTunes lookup API in the link's country. Nothing to sign in to or sync. */
export default {
  id: "appstore",
  name: "App Store",
  site: "https://apps.apple.com",
  async fromUrl(url, page) {
    const [, cc = "us", id] = (url.hostname === "apps.apple.com" && url.pathname.match(LINK)) || [];
    if (!id) return undefined;
    const href = `https://apps.apple.com/${cc}/app/id${id}`;
    try {
      const res = await fetchPublic(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
      const app = res.ok ? ((await res.json()) as { results?: App[] }).results?.[0] : undefined;
      if (app?.trackName) return parse(app, id, href);
    } catch {}
    return fallback(id, href, page);
  },
  css: `
.appstore { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.plugin-body[data-view="detail"] .appstore { gap: 16px; flex-wrap: wrap; }
.appstore-icon { width: 64px; height: 64px; flex: none; overflow: hidden; border-radius: 22.5%; background: var(--muted); outline: 1px solid var(--border); outline-offset: -1px; }
.plugin-body[data-view="detail"] .appstore-icon { width: 128px; height: 128px; }
.plugin-body .appstore-icon img { height: 100%; border-radius: inherit; outline: none; }
.appstore-body { flex: 1; min-width: 0; }
.appstore-body > * + * { margin-top: 4px; }
.plugin-body[data-view="detail"] .appstore-body > * + * { margin-top: 8px; }
.plugin-body .appstore-title { font-size: 15px; font-weight: 500; }
.plugin-body[data-view="card"] .appstore-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .appstore-title { font-size: 18px; font-weight: 600; }
.appstore-line { display: flex; flex-wrap: wrap; gap: 0 12px; min-width: 0; }
.plugin-body[data-view="card"] .appstore-line { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; }
.appstore-line > span:first-child { overflow: hidden; text-overflow: ellipsis; }
.appstore-line > span + span { flex: none; }
.plugin-body .metrics .appstore-stars { display: inline-flex; gap: 1px; }
.plugin-body .appstore-stars .icon { width: 14px; height: 14px; }
.plugin-body .appstore-stars .on { fill: currentColor; }
.appstore-shots { display: flex; gap: 8px; width: 100%; overflow-x: auto; }
.plugin-body[data-view="detail"] .appstore-shots img { flex: none; width: auto; height: 360px; }
.plugin-body[data-view="detail"] .appstore > .text { width: 100%; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const [art, ...shots] = b.attachments.filter((a) => a.type === "image");
    const metrics = html`<p class="metrics">
      ${m.price && html`<span>${icon("price")}<b>${m.price}</b></span>`}
      ${m.rating !== undefined && m.ratings ? html`<span>${stars(m.rating)}<b>${m.rating.toFixed(1)}</b>${count.format(m.ratings)}</span>` : ""}
      ${view === "detail" && m.version && html`<span>${icon("version")}<b>${m.version}</b>${m.updatedAt && html`<time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time>`}</span>`}
    </p>`;
    return html`<article class="appstore">
      <div class="appstore-icon">${art && html`<img src="${mediaSrc(art)}" alt="" width="512" height="512" loading="lazy" />`}</div>
      <div class="appstore-body">
        <h3 class="appstore-title" dir="auto">${b.title}</h3>
        ${(m.seller || m.genre) && html`<p class="meta appstore-line">${m.seller && html`<span dir="auto">${m.seller}</span>`}${m.genre && html`<span>${m.genre}</span>`}</p>`}
        ${metrics}
      </div>
      ${view === "detail" && shots.length > 0 && html`<div class="appstore-shots">${shots.map((s) => html`<img src="${mediaSrc(s)}" alt="" width="${size(s.url)[0]}" height="${size(s.url)[1]}" loading="lazy" />`)}</div>`}
      ${view === "detail" && m.description && html`<p class="text" dir="auto">${m.description}</p>`}
    </article>`;
  },
} satisfies Plugin;
