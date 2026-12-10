import {
  blocks,
  definePlugin,
  formatCount,
  formatFull,
  mediaSrc,
  type Attachment,
  type Item,
  type MetricItem,
} from "bookmarkio";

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
  sellerUrl?: string;
  artistViewUrl?: string;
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

// Screenshot URLs end in their size, e.g. ".../392x696bb.png".
const screenshotSize = (u: string) => {
  const m = u.match(/\/(\d+)x(\d+)\w*\.\w+$/);
  return { width: Number(m?.[1]) || 392, height: Number(m?.[2]) || 696 };
};

export function parse(a: App, id: string, url: string): Item<Meta> {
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
  const attachments: Attachment[] = [
    ...(a.artworkUrl512 ? [{ type: "image" as const, url: a.artworkUrl512, width: 512, height: 512, alt: a.trackName }] : []),
    ...[...shots].map((u) => ({ type: "image" as const, url: u, ...screenshotSize(u) })),
  ];
  return {
    externalId: id,
    url,
    title: a.trackName,
    author: a.sellerName,
    creator: a.sellerName ? { name: a.sellerName, url: a.sellerUrl ?? a.artistViewUrl } : undefined,
    site: { name: "App Store" },
    createdAt: a.releaseDate,
    text: [a.trackName, meta.seller, meta.description].join("\n"),
    attachments,
    meta,
  };
}

/** App Store apps, read from Apple's public iTunes lookup API in the link's country. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "appstore",
  name: "App Store",
  site: "https://apps.apple.com",
  match(url) {
    const [, cc = "us", id] = (url.hostname === "apps.apple.com" && url.pathname.match(LINK)) || [];
    return id ? { externalId: id, url: `https://apps.apple.com/${cc}/app/id${id}` } : undefined;
  },
  async read(url, ctx) {
    const [, cc = "us", id] = (url.hostname === "apps.apple.com" && url.pathname.match(LINK)) || [];
    if (!id) return undefined;
    const href = `https://apps.apple.com/${cc}/app/id${id}`;
    try {
      const data = await ctx.json<{ results?: App[] }>(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`);
      const app = data.results?.[0];
      if (app?.trackName) return parse(app, id, href);
    } catch {}
    const page = await ctx.page();
    return ctx.fallback<Meta>({
      externalId: id,
      url: href,
      site: { name: "App Store" },
      meta: { seller: "", description: page.description ?? "" },
    });
  },
  render(b, view) {
    const m = b.meta;
    const [art, ...shots] = b.attachments.filter((a) => a.type === "image");
    const subtitle = [m.seller, m.genre].filter(Boolean).join(" · ");
    const metrics: MetricItem[] = [
      ...(m.price ? [{ icon: "tag" as const, value: m.price, label: "Price" }] : []),
      ...(m.rating !== undefined && m.ratings
        ? [{
            icon: "star" as const,
            value: `${m.rating.toFixed(1)} (${view === "detail" ? formatFull(m.ratings) : formatCount(m.ratings)})`,
            title: `${m.rating.toFixed(1)} of 5 (${formatFull(m.ratings)} ratings)`,
            label: `${m.rating.toFixed(1)} of 5`,
          }]
        : []),
      ...(view === "detail" && m.version ? [{ icon: "refresh" as const, value: m.version, label: "Version" }] : []),
      ...(view === "detail" && m.updatedAt ? [{ time: m.updatedAt }] : []),
    ];
    return {
      layout: view === "card" && art ? "media-aside" : undefined,
      blocks: blocks(
        art && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(art),
            width: art.width ?? 512,
            height: art.height ?? 512,
            aspect: 1,
            alt: art.alt ?? b.title ?? "",
          }],
        },
        { kind: "title", text: b.title ?? b.externalId, suffix: view === "detail" && m.version ? `v${m.version}` : undefined },
        subtitle && { kind: "text", content: subtitle, tone: "muted" },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && shots.length > 0 && {
          kind: "media",
          layout: "gallery",
          items: shots.map((s) => ({
            type: "image" as const,
            src: mediaSrc(s),
            width: s.width ?? screenshotSize(s.url).width,
            height: s.height ?? screenshotSize(s.url).height,
            alt: s.alt ?? "",
          })),
        },
        view === "detail" && m.description && { kind: "text", content: m.description },
      ),
    };
  },
});
