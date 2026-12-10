import {
  articleContent,
  articleText,
  blocks,
  decodeHtml,
  definePlugin,
  mediaSrc,
  type Attachment,
  type Item,
  type MediaItem,
  type MetricItem,
} from "bookmarkio";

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
const LABELS: Record<Platform, string> = { windows: "Windows", mac: "macOS", linux: "Linux" };

const plain = (s = "") => decodeHtml(s.replace(/<[^>]*>/g, "")).trim();

export function parse(d: App, id: string, url: string): Item<Meta> {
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
  const screenshots = (d.screenshots ?? []).map((s) => s.path_full || s.path_thumbnail).filter((u): u is string => !!u);
  const trailers = (d.movies ?? [])
    .map((m) => m.mp4?.max || m.mp4?.[480] || m.webm?.max || m.webm?.[480] || m.hls_h264 || m.dash_h264)
    .filter((u): u is string => !!u);
  const gallery: Attachment[] = [
    ...(d.header_image ? [{ type: "image" as const, url: d.header_image, width: 460, height: 215, alt: d.name }] : []),
    ...screenshots.map((u) => ({ type: "image" as const, url: u, width: 600, height: 338 })),
    ...trailers.map((u) => ({ type: "video" as const, url: u, width: 1280, height: 720, poster: d.header_image })),
  ];
  if (content) meta.body = content;
  if (inline?.length) meta.media = gallery.map((a) => a.url);
  return {
    externalId: id,
    url,
    title: d.name,
    author: meta.developers[0],
    creator: meta.developers[0] ? { name: meta.developers[0] } : undefined,
    site: { name: "Steam" },
    createdAt: Number.isNaN(at) ? undefined : new Date(at).toISOString(),
    text: [d.name, meta.developers.join(", "), meta.genres.join(", "), articleText(content) || meta.description].join("\n"),
    attachments: [...new Map([...gallery, ...(inline ?? [])].map((a) => [a.url, a])).values()],
    meta,
  };
}

/** Steam store pages, read from the store's public appdetails API. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "steam",
  name: "Steam",
  site: "https://store.steampowered.com",
  match(url) {
    const id = url.hostname === "store.steampowered.com" ? url.pathname.match(LINK)?.[1] : undefined;
    return id ? { externalId: id, url: `https://store.steampowered.com/app/${id}` } : undefined;
  },
  async read(url, ctx) {
    const id = url.hostname === "store.steampowered.com" ? url.pathname.match(LINK)?.[1] : undefined;
    if (!id) return undefined;
    const href = `https://store.steampowered.com/app/${id}`;
    try {
      const data = await ctx.json<Record<string, { success: boolean; data?: App }>>(
        `https://store.steampowered.com/api/appdetails?appids=${id}&cc=us&l=english`,
      );
      const app = data[id];
      if (app?.success && app.data?.name) return parse(app.data, id, href);
    } catch {}
    const page = await ctx.page();
    return ctx.fallback<Meta>({
      externalId: id,
      url: href,
      site: { name: "Steam" },
      meta: { developers: [], publishers: [], genres: [], platforms: [], description: page.description ?? "" },
    });
  },
  render(b, view) {
    const m = b.meta;
    const [art, ...shots] = b.attachments.filter((a) => a.type === "image" && (!m.media || m.media.includes(a.url)));
    const trailers: MediaItem[] = view === "detail"
      ? b.attachments.flatMap((a, index): MediaItem[] => {
          if (a.type !== "video" || (m.media && !m.media.includes(a.url))) return [];
          const poster = a.poster ?? (art ? mediaSrc(art) : undefined);
          if (!a.path && /\.(m3u8|mpd)(?:[?#]|$)/i.test(a.url)) {
            return [{ type: "video", poster, playAttachment: index, width: a.width ?? 1280, height: a.height ?? 720, aspect: 16 / 9 }];
          }
          return [{ type: "video", src: mediaSrc(a), poster, width: a.width ?? 1280, height: a.height ?? 720, aspect: 16 / 9 }];
        })
      : [];
    const devs = m.developers ?? [];
    const pubs = m.publishers ?? [];
    const genres = m.genres ?? [];
    const platforms = m.platforms ?? [];
    const maker = view === "card" ? devs[0] : [...new Set([...devs, ...pubs])].join(", ");
    const priceValue = m.price ? (m.discount ? `${m.price} (-${m.discount}%)` : m.price) : undefined;
    const metrics: MetricItem[] = [
      ...(priceValue
        ? [{
            icon: "tag" as const,
            value: priceValue,
            title: m.was ? `${m.price} (was ${m.was})` : m.price,
            label: "Price",
            tone: m.discount ? ("green" as const) : undefined,
          }]
        : []),
      ...(m.released ? [{ icon: "calendar" as const, label: m.released }] : []),
      ...(platforms.length > 0 ? [{ label: platforms.map((p) => LABELS[p]).join(" · ") }] : []),
      ...(m.recommendations ? [{ icon: "thumbs-up" as const, value: m.recommendations, label: "Recommendations" }] : []),
      ...(m.metacritic ? [{ icon: "check-circle" as const, value: m.metacritic, label: "Metacritic" }] : []),
    ];
    return {
      layout: view === "card" && art ? "media-aside" : undefined,
      blocks: blocks(
        art && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(art),
            width: art.width ?? 460,
            height: art.height ?? 215,
            aspect: 460 / 215,
            alt: art.alt ?? b.title ?? "",
          }],
        },
        { kind: "title", text: b.title ?? b.externalId },
        maker && { kind: "text", content: maker, tone: "muted" },
        genres.length > 0 && {
          kind: "chips",
          items: genres.map((label) => ({ label })),
          singleLine: view === "card",
        },
        view === "detail" && (m.body ? { kind: "article", html: m.body } : m.description && { kind: "text", content: m.description }),
        metrics.length > 0 && { kind: "metrics", items: metrics },
        trailers.length > 0 && { kind: "media", items: trailers },
        view === "detail" && shots.length > 0 && {
          kind: "media",
          layout: "gallery",
          items: shots.map((s) => ({
            type: "image" as const,
            src: mediaSrc(s),
            width: s.width ?? 600,
            height: s.height ?? 338,
            aspect: 16 / 9,
            alt: s.alt ?? "",
          })),
        },
      ),
    };
  },
});
