import { html, mediaSrc, type Bookmark, type Html } from "../../src/contracts";

type Review = { author?: string; avatar?: string; rating?: number; date?: string; text?: string; photos?: string[]; reply?: string };

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const FIRST_PHOTOS = 6;
const FIRST_REVIEWS = 3;
const words = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

/** The place's photos and written reviews from meta.place, for the place card. Each section exists only when it has something to show. */
export function placeGallery(b: Bookmark) {
  const m = b.meta as { mapImage?: string; placePhoto?: string; place?: { photos?: unknown; reviews?: unknown } };
  // The saved copy when there is one. Anything else must be https: it ends up in src.
  const source = (url: unknown) => {
    const saved = b.attachments.find(a => a.type === "image" && a.url === url);
    return saved ? mediaSrc(saved) : typeof url === "string" && /^https:\/\//i.test(url) ? url : undefined;
  };
  const pictures = (urls: unknown, skip: unknown[] = []) => {
    const hidden = new Set(skip.map(source));
    return [...new Set(Array.isArray(urls) ? urls.map(source) : [])].filter((s): s is string => !!s && !hidden.has(s));
  };
  // The card already shows the map and the website's photo.
  const photos = pictures(m.place?.photos, [m.mapImage, m.placePhoto]);
  const reviews = (Array.isArray(m.place?.reviews) ? m.place.reviews as Review[] : []).filter(r => r && typeof r === "object")
    .map(r => ({ name: words(r.author), avatar: source(r.avatar), date: words(r.date), text: words(r.text), reply: words(r.reply), photos: pictures(r.photos),
      rating: typeof r.rating === "number" && r.rating > 0 && r.rating <= 5 ? Math.round(r.rating) : undefined }))
    .filter(r => r.text || r.photos.length || r.rating);

  const thumb = (src: string, label: string, size: [number, number]) =>
    html`<button type="button" class="place-photo" aria-label="${label}"><img src="${src}" alt="" width="${size[0]}" height="${size[1]}" loading="lazy" /></button>`;
  // A native <details>: the rest opens in place, from the keyboard too, with no script.
  const section = (title: string, items: Html[], first: number, noun: string) => items.length > 0 && html`<section class="place-section">
    <h4>${title}</h4>
    <div class="place-list" data-kind="${noun}">${items.slice(0, first)}</div>
    ${items.length > first && html`<details class="place-more">
      <summary><span>Show ${items.length - first} more ${noun}${items.length - first === 1 ? "" : "s"}</span><span>Show fewer</span></summary>
      <div class="place-list" data-kind="${noun}">${items.slice(first)}</div>
    </details>`}
  </section>`;

  const review = (r: (typeof reviews)[number]) => {
    const when = r.date && (/^\d{4}-\d\d-\d\d/.test(r.date) && !isNaN(Date.parse(r.date))
      ? html`<time datetime="${r.date}">${day.format(new Date(r.date))}</time>` : html`<span>${r.date}</span>`);
    const stars = r.rating && html`<span class="place-review-stars" role="img" aria-label="${r.rating} out of 5">${"★".repeat(r.rating)}<span>${"★".repeat(5 - r.rating)}</span></span>`;
    const who = r.name ?? "reviewer";
    return html`<article class="place-review">
      <header class="place-reviewer">
        ${r.avatar ? html`<img class="avatar" src="${r.avatar}" alt="" width="36" height="36" loading="lazy" />` : r.name && html`<span class="avatar">${[...r.name][0]}</span>`}
        <span class="place-who">${r.name && html`<b dir="auto">${r.name}</b>`}<span class="meta">${stars}${when}</span></span>
      </header>
      ${r.text && html`<p class="text" dir="auto">${r.text}</p>`}
      ${r.photos.length > 0 && html`<div class="place-thumbs">${r.photos.map((src, i) => thumb(src, `Open photo ${i + 1} of ${r.photos.length} by ${who}`, [80, 80]))}</div>`}
      ${r.reply && html`<div class="place-reply"><b>Response from the owner</b><p class="text" dir="auto">${r.reply}</p></div>`}
    </article>`;
  };

  return html`${section("Photos", photos.map((src, i) => thumb(src, `Open photo ${i + 1} of ${photos.length}`, [400, 300])), FIRST_PHOTOS, "photo")}${section("Reviews", reviews.map(review), FIRST_REVIEWS, "review")}`;
}

export const placeGalleryCss = `
.place-list[data-kind="photo"] { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.place-section > h4 { margin-bottom: 8px; font-size: 14px; }
.place-more { margin-top: 8px; padding: 0; border: 0; }
.place-more > summary { display: block; width: fit-content; padding: 2px 4px; margin-left: -4px; border-radius: 6px; font-size: 14px; color: var(--brand); cursor: pointer; list-style: none; }
.place-more > summary::-webkit-details-marker { display: none; }
.place-more > summary:hover { text-decoration: underline; }
.place-more[open] > summary > :first-child, .place-more:not([open]) > summary > :last-child { display: none; }
.place-more > summary:focus-visible, .place-photo:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.plugin-body .place-photo > img:not(.avatar) { height: 100%; border-radius: 0; outline: none; }
.place-photo { display: block; padding: 0; border-radius: 10px; overflow: hidden; background: var(--muted); cursor: zoom-in; }
.place-list[data-kind="photo"] .place-photo { aspect-ratio: 4 / 3; }
.place-list[data-kind="review"] > * + * { margin-top: 16px; }
.place-reviewer { display: flex; align-items: center; gap: 10px; min-width: 0; }
.place-who { display: flex; flex-direction: column; min-width: 0; }
.place-who > b { font-weight: 600; }
.plugin-body .place-reviewer span.avatar { display: grid; place-items: center; color: var(--muted-foreground); font-weight: 600; text-transform: uppercase; }
.place-who .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0 8px; }
.place-review-stars { color: #fbbc04; letter-spacing: 1px; white-space: nowrap; }
.place-review-stars > span { color: color-mix(in srgb, var(--muted-foreground) 35%, transparent); }
.place-review > * + * { margin-top: 8px; }
.place-thumbs { display: flex; flex-wrap: wrap; gap: 6px; }
.place-thumbs .place-photo { width: 80px; height: 80px; }
.place-reply { padding-left: 12px; border-left: 2px solid var(--border); font-size: 14px; }
.place-reply > b { color: var(--muted-foreground); font-weight: 500; }`;
