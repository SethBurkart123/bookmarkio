import { blocks, definePlugin, formatDuration, mediaSrc, type Attachment } from "bookmarkio";

export type Meta = { authorUrl?: string; duration?: number };

type OEmbed = {
  title?: string;
  author_name?: string;
  author_url?: string;
  description?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  width?: number;
  height?: number;
  duration?: number;
  upload_date?: string;
};

const PAGE = /^\/(?:channels\/[\w-]+\/)?(\d+)(?:\/([\da-f]+))?\/?$/;
const PLAYER = /^\/video\/(\d+)\/?$/;

function parseUrl(url: URL) {
  const host = url.hostname.replace(/^www\./, "");
  const match = host === "vimeo.com" ? url.pathname.match(PAGE) : host === "player.vimeo.com" ? url.pathname.match(PLAYER) : null;
  if (!match) return;
  const id = match[1]!;
  // An unlisted video is reachable only with its hash; the player carries it as ?h=.
  const hash = match[2] ?? url.searchParams.get("h")?.match(/^[\da-f]+$/)?.[0];
  return { id, url: `https://vimeo.com/${id}${hash ? `/${hash}` : ""}` };
}

/** A Vimeo video from its public oEmbed: title, creator, poster, duration and upload date. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "vimeo",
  name: "Vimeo",
  site: "https://vimeo.com",
  match(url) {
    const p = parseUrl(url);
    return p ? { externalId: p.id, url: p.url } : undefined;
  },
  async read(url, ctx) {
    const p = parseUrl(url);
    if (!p) return;
    const o = await ctx
      .json<OEmbed>(`https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(p.url)}`)
      .catch(() => ({}) as OEmbed);
    const page = !o.title || !o.thumbnail_url ? await ctx.page().catch(() => undefined) : undefined;
    const title = o.title ?? page?.title;
    const poster = o.thumbnail_url ?? page?.image;
    const author = o.author_name ?? page?.author;
    const attachments: Attachment[] = [
      ...(poster ? [{ type: "image" as const, url: poster, width: o.thumbnail_width ?? 1280, height: o.thumbnail_height ?? 720, alt: title }] : []),
      { type: "video", url: p.url, width: o.width ?? 1280, height: o.height ?? 720, poster, duration: o.duration },
    ];
    return {
      externalId: p.id,
      url: p.url,
      title,
      text: o.description ?? page?.description ?? "",
      author,
      creator: author ? { name: author, url: o.author_url } : undefined,
      site: { name: "Vimeo" },
      // shortcut: upload_date has no zone and is read as UTC; Vimeo's may be US Eastern, so the time can be off by hours.
      createdAt: o.upload_date ? new Date(`${o.upload_date.replace(" ", "T")}Z`).toISOString() : page?.publishedAt,
      attachments,
      meta: { authorUrl: o.author_url, duration: o.duration },
    };
  },
  render(b, view) {
    const m = b.meta;
    const poster = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const index = b.attachments.findIndex((a) => a.type === "video");
    const video = index >= 0 ? b.attachments[index] : undefined;
    const authorUrl = b.creator?.url ?? m.authorUrl;
    return {
      layout: !detail ? "media-aside" : undefined,
      blocks: blocks(
        {
          kind: "media",
          items: [{
            type: "video",
            src: detail && video?.path ? mediaSrc(video) : undefined,
            poster: poster ? mediaSrc(poster) : video?.poster,
            playAttachment: detail && video?.path ? undefined : detail && index >= 0 ? index : "",
            url: b.url,
            width: video?.width ?? 1280,
            height: video?.height ?? 720,
            aspect: 16 / 9,
            badge: m.duration != null ? formatDuration(m.duration) : undefined,
          }],
        },
        { kind: "title", text: b.title ?? b.externalId },
        b.author && {
          kind: "text",
          content: detail && authorUrl ? [{ text: b.author, url: authorUrl }] : b.author,
          tone: "muted",
        },
        b.createdAt && { kind: "metrics", items: [{ time: b.createdAt }] },
        detail && b.text && { kind: "text", content: b.text },
      ),
    };
  },
});
