import { blocks, definePlugin, mediaSrc, type Author } from "bookmarkio";

export type Meta = { name?: string; authorUrl?: string; handle: string };

type OEmbed = { title?: string; author_name?: string; author_url?: string; thumbnail_url?: string; thumbnail_width?: number; thumbnail_height?: number };

const PEN = /^\/([\w-]+)\/(?:pen|full|details)\/(\w+)/;

function parse(url: URL) {
  const [, user = "", id] = url.hostname.replace(/^www\./, "") === "codepen.io" ? (url.pathname.match(PEN) ?? []) : [];
  return id ? { user, id, url: `https://codepen.io/${user}/pen/${id}` } : undefined;
}

/** A CodePen pen from its public oEmbed: title, author and thumbnail. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "codepen",
  name: "CodePen",
  site: "https://codepen.io",
  match(url) {
    const p = parse(url);
    return p ? { externalId: p.id, url: p.url } : undefined;
  },
  async read(url, ctx) {
    const p = parse(url);
    if (!p) return;
    const o = await ctx
      .json<OEmbed>(`https://codepen.io/api/oembed?format=json&url=${encodeURIComponent(p.url)}`)
      .catch(() => undefined);
    if (!o?.title) {
      return ctx.fallback<Meta>({
        externalId: p.id,
        url: p.url,
        creator: { name: p.user, handle: p.user, url: `https://codepen.io/${p.user}` },
        site: { name: "CodePen" },
        meta: { handle: p.user },
      });
    }
    const page = !o.thumbnail_url ? await ctx.page().catch(() => undefined) : undefined;
    const thumb = o.thumbnail_url ?? page?.image;
    const authorName = o.author_name ?? p.user;
    const authorUrl = o.author_url ?? `https://codepen.io/${p.user}`;
    return {
      externalId: p.id,
      url: p.url,
      title: o.title,
      text: page?.description ?? "",
      author: authorName,
      creator: { name: authorName, handle: p.user, url: authorUrl },
      site: { name: "CodePen" },
      attachments: thumb
        ? [{ type: "image", url: thumb, width: o.thumbnail_width ?? 640, height: o.thumbnail_height ?? 360, alt: o.title }]
        : [],
      meta: { name: o.author_name, authorUrl: o.author_url, handle: p.user },
    };
  },
  render(b) {
    const m = b.meta;
    const thumb = b.attachments.find((a) => a.type === "image");
    const author: Author | undefined = b.creator ?? (m.name || m.handle || b.author
      ? { name: m.name || b.author || m.handle, handle: m.handle || undefined, url: m.authorUrl }
      : undefined);
    return {
      blocks: blocks(
        author && { kind: "header", author },
        b.title && { kind: "title", text: b.title },
        thumb && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(thumb),
            width: thumb.width ?? 640,
            height: thumb.height ?? 360,
            aspect: 16 / 9,
            alt: thumb.alt ?? b.title ?? "",
            url: b.url,
          }],
        },
      ),
    };
  },
});
