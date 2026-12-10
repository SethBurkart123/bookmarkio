import { blocks, definePlugin, mediaSrc, type Attachment, type MetricItem } from "bookmarkio";

type Kind = "song" | "album" | "artist" | "podcast";
export type Meta = { kind: Kind; artist?: string; genre?: string; year?: string; count?: number };

type Result = {
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artistViewUrl?: string;
  artworkUrl100?: string;
  previewUrl?: string;
  primaryGenreName?: string;
  releaseDate?: string;
  trackCount?: number;
  trackTimeMillis?: number;
};

const MUSIC = /^\/([a-z]{2})\/(album|artist)\/(?:[^/]+\/)?(\d+)/;
const PODCAST = /^\/([a-z]{2})\/podcast\/(?:[^/]+\/)?id(\d+)/;

function parse(url: URL): { cc: string; kind: Kind; id: string } | undefined {
  if (url.hostname === "podcasts.apple.com") {
    const [, cc, id] = url.pathname.match(PODCAST) ?? [];
    return id ? { cc: cc!, kind: "podcast", id } : undefined;
  }
  if (url.hostname !== "music.apple.com") return;
  const [, cc, type, id] = url.pathname.match(MUSIC) ?? [];
  if (!id) return;
  const song = type === "album" && url.searchParams.get("i");
  return song ? { cc: cc!, kind: "song", id: song } : { cc: cc!, kind: type as Kind, id };
}

const canonicalUrl = ({ cc, kind, id }: { cc: string; kind: Kind; id: string }) =>
  kind === "podcast"
    ? `https://podcasts.apple.com/${cc}/podcast/id${id}`
    : kind === "song"
      ? `https://music.apple.com/${cc}/song/${id}`
      : `https://music.apple.com/${cc}/${kind}/${id}`;

/** An Apple Music song, album or artist, or an Apple Podcasts show, from the public iTunes lookup API. */
export default definePlugin<Meta>({
  id: "applemusic",
  name: "Apple Music & Podcasts",
  site: "https://music.apple.com",
  match(url) {
    const link = parse(url);
    return link ? { externalId: `${link.kind}:${link.id}`, url: canonicalUrl(link) } : undefined;
  },
  async read(url, ctx) {
    const link = parse(url);
    if (!link) return;
    const { cc, kind, id } = link;
    const href = canonicalUrl(link);
    const siteName = kind === "podcast" ? "Apple Podcasts" : "Apple Music";
    const r = await ctx
      .json<{ results?: Result[] }>(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`)
      .then((j) => j.results?.[0])
      .catch(() => undefined);
    const apiTitle = kind === "song" ? r?.trackName : kind === "artist" ? r?.artistName : r?.collectionName;
    const apiCover = r?.artworkUrl100?.replace(/100x100/, "600x600");
    const page = !apiTitle || !apiCover ? await ctx.page().catch(() => undefined) : undefined;
    const meta: Meta = {
      kind,
      artist: kind === "artist" ? undefined : r?.artistName,
      genre: r?.primaryGenreName,
      year: r?.releaseDate?.slice(0, 4),
      count: kind === "album" ? r?.trackCount : undefined,
    };
    const title = apiTitle ?? page?.title;
    const cover = apiCover ?? page?.image;
    const preview = kind === "song" ? r?.previewUrl : undefined;
    const attachments: Attachment[] = [
      ...(cover ? [{ type: "image" as const, url: cover, width: 600, height: 600, alt: title }] : []),
      ...(preview
        ? [{ type: "audio" as const, url: preview, duration: r?.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : undefined }]
        : []),
    ];
    return {
      externalId: `${kind}:${id}`,
      url: href,
      title,
      text: page?.description ?? [title, meta.artist, meta.genre].filter(Boolean).join(" · "),
      author: meta.artist,
      creator: meta.artist ? { name: meta.artist, url: r?.artistViewUrl } : undefined,
      site: { name: siteName },
      createdAt: r?.releaseDate ?? page?.publishedAt,
      attachments,
      meta,
    };
  },
  render(b, view) {
    const m = b.meta;
    const cover = b.attachments.find((a) => a.type === "image");
    const preview = view === "detail" ? b.attachments.find((a) => a.type === "audio" || a.type === "other") : undefined;
    const metrics: MetricItem[] = [
      ...(m.artist ? [{ icon: "users" as const, label: m.artist, url: b.creator?.url }] : []),
      ...(m.genre ? [{ icon: "music" as const, label: m.genre }] : []),
      ...(m.year ? [{ icon: "calendar" as const, label: m.year }] : []),
      ...(m.count ? [{ icon: "list" as const, label: `${m.count} tracks` }] : []),
    ];
    return {
      layout: view === "card" && cover ? "media-aside" : undefined,
      blocks: blocks(
        cover && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(cover),
            width: cover.width ?? 600,
            height: cover.height ?? 600,
            aspect: 1,
            alt: cover.alt ?? b.title ?? "",
          }],
        },
        { kind: "title", text: b.title ?? b.externalId, chips: [{ label: m.kind }] },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        preview && { kind: "media", items: [{ type: "audio", src: mediaSrc(preview) }] },
      ),
    };
  },
});
