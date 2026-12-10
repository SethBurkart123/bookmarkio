import { blocks, definePlugin, mediaSrc, type MetricItem } from "bookmarkio";

export type Meta = { authorUrl?: string; width?: number; height?: number; license?: string };

type OEmbed = {
  title?: string;
  author_name?: string;
  author_url?: string;
  url?: string;
  width?: number | string;
  height?: number | string;
  license?: string;
  web_page?: string;
};

const PHOTO = /^\/photos\/[^/]+\/(\d+)/;

function matchInfo(url: URL) {
  const host = url.hostname.replace(/^(www|m)\./, "");
  const id = host === "flickr.com" ? url.pathname.match(PHOTO)?.[1] : undefined;
  if (id) return { id, short: false as const };
  if (host === "flic.kr" && /^\/p\/\w+/.test(url.pathname)) return { id: undefined, short: true as const };
}

/** A Flickr photo from its public oEmbed: the photo, title, photographer and licence. */
export default definePlugin<Meta>({
  id: "flickr",
  name: "Flickr",
  site: "https://www.flickr.com",
  match(url) {
    const m = matchInfo(url);
    if (!m) return;
    return m.id ? { externalId: m.id, url: `https://www.flickr.com${url.pathname}` } : true;
  },
  async read(url, ctx) {
    const m = matchInfo(url);
    if (!m) return;
    const o = await ctx
      .json<OEmbed>(`https://www.flickr.com/services/oembed/?format=json&url=${encodeURIComponent(url.href)}`)
      .catch(() => undefined);
    const webPath = o?.web_page ? URL.parse(o.web_page)?.pathname : undefined;
    const photoId = m.id ?? webPath?.match(PHOTO)?.[1];
    if (!o?.url || !photoId) {
      return ctx.fallback<Meta>({ site: { name: "Flickr" }, meta: {} });
    }
    const width = Number(o.width) || undefined;
    const height = Number(o.height) || undefined;
    return {
      externalId: photoId,
      url: o.web_page ?? `https://www.flickr.com${url.pathname}`,
      title: o.title,
      text: o.title ?? "",
      author: o.author_name,
      creator: o.author_name ? { name: o.author_name, url: o.author_url } : undefined,
      site: { name: "Flickr" },
      attachments: [{ type: "image", url: o.url, width, height, alt: o.title }],
      meta: { authorUrl: o.author_url, width, height, license: o.license },
    };
  },
  render(b) {
    const m = b.meta;
    const photo = b.attachments.find((a) => a.type === "image");
    const width = photo?.width ?? m.width;
    const height = photo?.height ?? m.height;
    const metrics: MetricItem[] = [
      ...(b.author ? [{ icon: "camera" as const, label: b.author, url: b.creator?.url ?? m.authorUrl }] : []),
      ...(m.license ? [{ icon: "license" as const, label: m.license }] : []),
    ];
    return {
      blocks: blocks(
        photo && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(photo),
            width,
            height,
            aspect: width && height ? width / height : 4 / 3,
            alt: photo.alt ?? b.title ?? "",
            url: b.url,
          }],
        },
        b.title && { kind: "title", text: b.title },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
