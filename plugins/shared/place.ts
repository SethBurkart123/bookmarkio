import { Html, html, mediaSrc, type Bookmark } from "../../src/contracts";
import { placeGallery, placeGalleryCss } from "./place-gallery";

export type Place = { address?: string; category?: string; rating?: number; reviews?: unknown; reviewCount?: string; phone?: string };

const icon = (paths: string) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${new Html(paths)}</svg>`;
const pin = icon('<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>');
const globe = icon('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>');
const phone = icon('<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>');
const copy = icon('<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>');
const navigate = icon('<polygon points="3 11 22 2 13 21 11 13 3 11"/>');
const open = icon('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');
const starPaths = html`${[0, 1, 2, 3, 4].map(i => html`<path transform="translate(${i * 24})" d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>`)}`;
// The gold stars are a nested svg clipped to the rating's width: no inline style, which the app's CSP drops.
const stars = (rating: number) => html`<svg class="place-stars" viewBox="0 0 120 24" role="img" aria-label="${rating.toFixed(1)} out of 5"><g class="place-base">${starPaths}</g><svg class="place-fill" width="${rating * 24}" height="24" viewBox="0 0 ${rating * 24} 24">${starPaths}</svg></svg>`;

const copyButton = (value: string, label: string) =>
  html`<button type="button" class="place-tool" data-copy="${value}" aria-label="${label}" title="${label}">${copy}</button>`;
const row = (symbol: Html, text: Html, tools?: Html) =>
  html`<li class="place-row">${symbol}<span class="place-text">${text}</span>${tools && html`<span class="place-tools">${tools}</span>`}</li>`;

/** A Google Maps place saved as a web link: its photo, rating and contact rows, and the map. Undefined for any other link. */
export function placeView(b: Bookmark) {
  const m = b.meta as { mapImage?: string; placePhoto?: string; placeWebsite?: string; place?: Place };
  if (!m.mapImage && !m.placePhoto && !m.placeWebsite && !m.place) return;
  const place = m.place ?? {};
  const find = (url?: string) => b.attachments.find(a => a.type === "image" && a.url === url);
  const photo = find(m.placePhoto);
  const map = find(m.mapImage);
  const picture = (a: NonNullable<typeof map>, isMap: boolean) => {
    const img = html`<div class="${isMap ? "web-image web-map" : "web-image"}"><img src="${mediaSrc(a)}" alt="" width="1200" height="628" loading="lazy" /></div>`;
    return isMap ? html`<a href="${b.url}" aria-label="Open ${b.title} in Google Maps">${img}</a>` : img;
  };
  const site = typeof m.placeWebsite === "string" ? URL.parse(m.placeWebsite) : null;
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([b.title, place.address].filter(Boolean).join(", "))}`;
  const tel = place.phone && `tel:${place.phone.replace(/[^\d+]/g, "")}`;
  const rating = typeof place.rating === "number" && html`<p class="place-rating">
    <b>${place.rating.toFixed(1)}</b>
    ${stars(place.rating)}
    ${(place.reviewCount || typeof place.reviews === "string") && html`<span class="meta">${place.reviewCount ?? String(place.reviews)}</span>`}
  </p>`;
  const rows = [
    place.address && row(pin, html`${place.address}`, copyButton(place.address, "Copy address")),
    site && /^https?:$/.test(site.protocol) && row(globe, html`<a href="${site.href}">${site.hostname.replace(/^www\./, "")}</a>`),
    place.phone && row(phone, html`<a class="place-call" href="${tel}">${place.phone}</a>`,
      html`${copyButton(place.phone, "Copy phone number")}<a class="place-tool" href="${tel}" aria-label="Call" title="Call">${phone}</a>`),
  ].filter(Boolean);
  const title = html`<h3 class="web-title" dir="auto">${b.title}</h3>`;
  return html`<article class="web-detail place">
    ${photo
      ? html`<div class="place-hero"><img src="${mediaSrc(photo)}" alt="" width="1200" height="628" loading="lazy" /><span class="place-blur"></span>${title}</div>`
      : html`${map && picture(map, true)}${title}`}
    ${rating}
    ${place.category && html`<p class="meta">${place.category}</p>`}
    ${!m.place && b.text && html`<p class="web-description" dir="auto">${b.text}</p>`}
    <p class="place-actions"><a class="place-primary" href="${directions}">${navigate}Directions</a><a href="${b.url}">${open}Open in Maps</a></p>
    ${rows.length > 0 && html`<ul class="place-rows">${rows}</ul>`}
    ${photo && map && html`<div class="place-map">${picture(map, true)}</div>`}
    ${placeGallery(b)}
  </article>`;
}

export const placeCss = `
/* The photo runs to the post's top and side edges (--post-pad is the detail pane's padding), fading into the page with the name set over the fade. */
.place-hero { position: relative; display: grid; align-items: end; margin: calc(-1 * var(--post-pad, 0px)) calc(-1 * var(--post-pad, 0px)) 0; aspect-ratio: 4 / 3; max-height: 70vh; overflow: hidden; background: var(--muted); }
.plugin-body .place-hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; outline: none; }
.place-hero::before, .place-blur, .place-hero::after { content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.place-hero::before { backdrop-filter: blur(4px); mask-image: linear-gradient(transparent 40%, #000 70%); }
.place-blur { backdrop-filter: blur(16px); mask-image: linear-gradient(transparent 65%, #000 90%); }
.place-hero::after { background: linear-gradient(transparent 35%, var(--background) 100%); }
.plugin-body[data-view="detail"] .place-hero .web-title { position: relative; z-index: 2; padding: 0 var(--post-pad, 0px) 12px; font-size: 32px; line-height: 1.1; font-weight: 700; letter-spacing: -0.02em; }
.place-rating { display: flex; align-items: center; gap: 6px; }
.place-rating + .meta { margin-top: 2px; }
.place-stars { width: 70px; height: 14px; flex: none; fill: currentColor; }
.place-base { color: color-mix(in srgb, var(--muted-foreground) 35%, transparent); }
.place-fill { color: #fbbc04; }
.place-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.plugin-body .place-actions a { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 9999px; font-size: 14px; font-weight: 500; color: var(--foreground); background: var(--muted); text-decoration: none; }
.plugin-body .place-actions a:hover { background: var(--accent); }
.plugin-body .place-actions a.place-primary { color: var(--primary-foreground); background: var(--primary); }
.plugin-body .place-actions a.place-primary:hover { opacity: 0.9; }
.plugin-body .place-rows { display: grid; margin: 12px -8px 0; list-style: none; padding: 0; }
.place-row { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 0 8px; border-radius: 8px; }
.place-row:is(:hover, :focus-within) { background: var(--muted); }
.place-row > .icon { color: var(--muted-foreground); }
.place-text { flex: 1; min-width: 0; }
.plugin-body .place-text .place-call { color: inherit; }
.place-tools { display: flex; gap: 2px; opacity: 0; }
.place-row:is(:hover, :focus-within) .place-tools { opacity: 1; }
@media (hover: none) { .place-tools { opacity: 1; } }
.plugin-body .place-tool { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 6px; color: var(--muted-foreground); cursor: pointer; text-decoration: none; }
.plugin-body .place-tool:is(:hover, :focus-visible) { color: var(--foreground); background: var(--accent); text-decoration: none; }
.plugin-body .place-tool:focus-visible { outline: 2px solid var(--ring); }
.place-map { width: min(100%, 360px); margin-inline: auto; }${placeGalleryCss}`;
