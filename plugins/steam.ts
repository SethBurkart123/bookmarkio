import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";
import { articleContent, articleText, renderArticle } from "./shared/article";

type Platform = "windows" | "mac" | "linux";

export type Meta = {
  developers: string[];
  publishers: string[];
  genres: string[];
  price?: string; // "Free", "$9.99" in US dollars (the API otherwise guesses the region from the address); absent before release
  was?: string; // the price before the discount
  discount?: number; // percent
  released?: string; // as the store words it: "Apr 18, 2011", "Coming soon"
  platforms: Platform[];
  metacritic?: number;
  recommendations?: number;
  description: string;
  body?: string;
  media?: string[];
};

type App = {
  name: string;
  short_description?: string;
  detailed_description?: string;
  about_the_game?: string;
  header_image?: string;
  developers?: string[];
  publishers?: string[];
  genres?: { description: string }[];
  is_free?: boolean;
  release_date?: { coming_soon: boolean; date: string };
  price_overview?: { discount_percent: number; initial_formatted: string; final_formatted: string };
  platforms?: Record<Platform, boolean>;
  metacritic?: { score: number };
  recommendations?: { total: number };
  screenshots?: { path_full?: string; path_thumbnail?: string }[];
  movies?: { mp4?: { max?: string; 480?: string }; webm?: { max?: string; 480?: string }; hls_h264?: string; dash_h264?: string }[];
};

const LINK = /^\/app\/(\d+)(?:\/|$)/;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };
const plain = (s = "") => s.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e: string) => ENTITIES[e]!).trim();

export function parse(d: App, id: string, url: string): Item {
  const p = d.price_overview;
  const released = d.release_date?.date || undefined;
  const at = !d.release_date?.coming_soon && released ? Date.parse(`${released} UTC`) : NaN;
  const { content, attachments: inline } = articleContent(d.detailed_description || d.about_the_game || "", url, { html: true });
  const meta: Meta = {
    developers: d.developers ?? [],
    publishers: d.publishers ?? [],
    genres: (d.genres ?? []).map((g) => g.description),
    price: p?.final_formatted || (d.is_free ? "Free" : undefined),
    was: (p?.discount_percent && p.initial_formatted) || undefined,
    discount: p?.discount_percent || undefined,
    released,
    platforms: (["windows", "mac", "linux"] as const).filter((k) => d.platforms?.[k]),
    metacritic: d.metacritic?.score,
    recommendations: d.recommendations?.total,
    description: plain(d.short_description),
  };
  const images = [d.header_image, ...(d.screenshots ?? []).map((s) => s.path_full || s.path_thumbnail)].filter((url): url is string => !!url);
  const trailers = (d.movies ?? []).map((m) => m.mp4?.max || m.mp4?.[480] || m.webm?.max || m.webm?.[480] || m.hls_h264 || m.dash_h264).filter((url): url is string => !!url);
  const gallery = [
    ...images.map((url) => ({ type: "image" as const, url })),
    ...trailers.map((url) => ({ type: "video" as const, url })),
  ];
  if (content) meta.body = content;
  if (inline?.length) meta.media = gallery.map((a) => a.url);
  return {
    externalId: id,
    url,
    title: d.name,
    author: meta.developers[0],
    createdAt: Number.isNaN(at) ? undefined : new Date(at).toISOString(),
    text: [d.name, meta.developers.join(", "), meta.genres.join(", "), articleText(content) || meta.description].join("\n"),
    attachments: [...new Map([...gallery, ...(inline ?? [])].map((a) => [a.url, a])).values()],
    meta,
  };
}

const fallback = (id: string, url: string, page: LinkMeta): Item => ({
  externalId: id,
  url,
  title: page.title,
  text: page.description ?? "",
  attachments: page.image ? [{ type: "image", url: page.image }] : [],
  meta: { developers: [], publishers: [], genres: [], platforms: [], description: page.description ?? "" } satisfies Meta,
});

const count = new Intl.NumberFormat(undefined, { notation: "compact" });

const ICONS = {
  price: ["M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z", "M7.5 8a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z"],
  released: ["M8 2v4", "M16 2v4", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M3 10h18"],
  recommendations: ["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],
  metacritic: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "m9 12 2 2 4-4"],
  windows: ["M3 3h8v8H3z", "M13 3h8v8h-8z", "M3 13h8v8H3z", "M13 13h8v8h-8z"],
  mac: ["M12 20.94c1.5 0 2.75 1.06 4 1.06 3 0 6-8 6-12.22A4.91 4.91 0 0 0 17 5c-2.22 0-4 1.44-5 2-1-.56-2.78-2-5-2a4.9 4.9 0 0 0-5 4.78C2 14 5 22 8 22c1.25 0 2.5-1.06 4-1.06Z", "M10 2c1 .5 2 2 2 5"],
  linux: ["m4 17 6-6-6-6", "M12 19h8"],
};
const LABELS: Record<Platform, string> = { windows: "Windows", mac: "macOS", linux: "Linux" };
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** Steam store pages, read from the store's public appdetails API. Nothing to sign in to or sync. */
export default {
  id: "steam",
  name: "Steam",
  site: "https://store.steampowered.com",
  async fromUrl(url, page) {
    const id = url.hostname === "store.steampowered.com" ? url.pathname.match(LINK)?.[1] : undefined;
    if (!id) return undefined;
    const href = `https://store.steampowered.com/app/${id}`;
    try {
      const res = await fetchPublic(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=us&l=english`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
      const app = res.ok ? ((await res.json()) as Record<string, { success: boolean; data?: App }>)[id] : undefined;
      if (app?.success && app.data?.name) return parse(app.data, id, href);
    } catch {}
    return fallback(id, href, page);
  },
  css: `
.steam { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.plugin-body[data-view="detail"] .steam { display: block; }
.plugin-body[data-view="detail"] .steam > * + * { margin-top: 12px; }
.steam-art { width: 184px; flex: none; aspect-ratio: 460 / 215; overflow: hidden; border-radius: 8px; background: var(--muted); }
.plugin-body[data-view="detail"] .steam-art { width: 100%; max-width: 460px; }
.plugin-body .steam-art img { height: 100%; border-radius: inherit; }
.steam-body { flex: 1; min-width: 0; }
.steam-body > * + * { margin-top: 4px; }
.plugin-body[data-view="detail"] .steam-body > * + * { margin-top: 8px; }
.plugin-body .steam-title { font-size: 15px; font-weight: 500; }
.plugin-body[data-view="card"] .steam-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .steam-title { font-size: 18px; font-weight: 600; }
.steam-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
.plugin-body[data-view="card"] .steam-line { flex-wrap: nowrap; overflow: hidden; }
.steam-line > span:first-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.steam-chip { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); font-size: 12px; line-height: 20px; }
.plugin-body .metrics .steam-price { gap: 6px; }
.steam-price s { opacity: 0.7; }
.plugin-body .metrics .steam-sale { color: var(--success); font-weight: 500; }
.plugin-body .metrics .steam-platforms { gap: 6px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const [art, ...shots] = b.attachments.filter((a) => a.type === "image" && (!m.media || m.media.includes(a.url)));
    const trailers = view === "detail" ? b.attachments.map((a, index) => {
      if (a.type !== "video" || (m.media && !m.media.includes(a.url))) return;
      return !a.path && /\.(m3u8|mpd)(?:[?#]|$)/i.test(a.url)
        ? html`<button type="button" data-play="${index}">Download trailer</button>`
        : html`<video src="${mediaSrc(a)}" width="1280" height="720" style="width: 100%; height: auto; aspect-ratio: 16 / 9" controls preload="none"></video>`;
    }) : [];
    const maker = view === "card" ? m.developers[0] : [...new Set([...m.developers, ...m.publishers])].join(", ");
    const metrics = html`<p class="metrics">
      ${m.price && html`<span class="steam-price">${icon("price")}${m.was && html`<s>${m.was}</s>`}<b class="${m.discount ? "steam-sale" : ""}">${m.price}</b></span>`}
      ${m.released && html`<span>${icon("released")}${m.released}</span>`}
      ${m.platforms.length > 0 && html`<span class="steam-platforms">${m.platforms.map((p) => icon(p, LABELS[p]))}</span>`}
      ${m.recommendations && html`<span title="Recommendations">${icon("recommendations")}<b>${count.format(m.recommendations)}</b></span>`}
      ${m.metacritic && html`<span title="Metacritic">${icon("metacritic")}<b>${m.metacritic}</b></span>`}
    </p>`;
    return html`<article class="steam">
      <div class="steam-art">${art && html`<img src="${mediaSrc(art)}" alt="" width="460" height="215" loading="lazy" />`}</div>
      <div class="steam-body">
        <h3 class="steam-title" dir="auto">${b.title}</h3>
        ${(maker || m.genres.length > 0) && html`<p class="meta steam-line">${maker && html`<span dir="auto">${maker}</span>`}${m.genres.map((g) => html`<span class="steam-chip">${g}</span>`)}</p>`}
        ${view === "detail" && (m.body ? renderArticle(m.body, b.attachments) : m.description && html`<p class="text" dir="auto">${m.description}</p>`)}
        ${metrics}
      </div>
      ${trailers}
      ${view === "detail" && shots.length > 0 && html`<div class="media">${shots.map((s) => html`<img src="${mediaSrc(s)}" alt="" width="600" height="338" loading="lazy" />`)}</div>`}
    </article>`;
  },
} satisfies Plugin;
