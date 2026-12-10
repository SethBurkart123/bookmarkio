import { parseHTML } from "linkedom";
import {
  blocks,
  decodeHtml,
  definePlugin,
  mediaSrc,
  type Attachment,
  type MediaItem,
  type MetricItem,
  type View,
} from "bookmarkio";

export type Meta = {
  channel: string;
  name: string;
  avatar?: string;
  views?: string;
  media?: { attachment: number; poster?: string }[];
};

const POST = /^\/(?:s\/)?(\w{4,})\/(\d+)\/?$/;
const toText = (s = "") => decodeHtml(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).trim();
const pick = (page: string, re: RegExp) => page.match(re)?.[1];

function parsePostUrl(url: URL): { channel: string; id: string } | undefined {
  const [, channel, id] = (url.hostname === "t.me" && url.pathname.match(POST)) || [];
  return channel && id ? { channel, id } : undefined;
}

export default definePlugin<Meta>({
  id: "telegram",
  name: "Telegram",
  site: "https://telegram.org",
  match(url) {
    const parsed = parsePostUrl(url);
    return parsed ? { externalId: `${parsed.channel}/${parsed.id}`, url: `https://t.me/${parsed.channel}/${parsed.id}` } : undefined;
  },
  async read(url, ctx) {
    const parsed = parsePostUrl(url);
    if (!parsed) return;
    const { channel, id } = parsed;
    const res = await ctx.fetch(`https://t.me/${channel}/${id}?embed=1&mode=tme`).catch(() => undefined);
    const page = res?.ok ? await res.text().catch(() => "") : "";
    const body = pick(page, /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const name = toText(pick(page, /class="tgme_widget_message_owner_name"[^>]*>([\s\S]*?)<\/a>/));
    if (!name) return;
    const { document } = parseHTML(page);
    const attachments: Attachment[] = [];
    const media: NonNullable<Meta["media"]> = [];
    const background = (el?: Element | null) => el?.getAttribute("style")?.match(/background-image:\s*url\(['"]?([^)'"]+)/i)?.[1];
    for (const el of document.querySelectorAll(".tgme_widget_message_photo_wrap, video.tgme_widget_message_video")) {
      const video = el.localName === "video";
      const src = video ? el.getAttribute("src") : background(el);
      if (!src || !/^https?:\/\//i.test(src)) continue;
      const thumb = video && (el.getAttribute("poster") || background(el.closest(".tgme_widget_message_video_player")?.querySelector(".tgme_widget_message_video_thumb")));
      const poster = thumb && /^https?:\/\//i.test(thumb) ? thumb : undefined;
      media.push({ attachment: attachments.length, poster });
      attachments.push(video ? { type: "video", url: src, poster } : { type: "image", url: src });
      if (poster) attachments.push({ type: "image", url: poster });
    }
    const avatar = pick(page, /tgme_widget_message_user_photo[^>]*>\s*<img src="([^"]+)"/);
    const meta: Meta = {
      channel,
      name,
      media,
      avatar,
      views: toText(pick(page, /class="tgme_widget_message_views">([^<]*)</)) || undefined,
    };
    return {
      externalId: `${channel}/${id}`,
      url: `https://t.me/${channel}/${id}`,
      author: `${name} (@${channel})`,
      creator: {
        name,
        handle: channel,
        url: `https://t.me/${channel}`,
        avatar,
      },
      site: { name: "Telegram" },
      createdAt: pick(page, /<time[^>]*datetime="([^"]+)"/),
      text: toText(body),
      attachments,
      meta,
    };
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const name = m.name ?? b.creator?.name ?? b.author ?? m.channel ?? "Telegram";
    const channel = m.channel ?? b.creator?.handle;
    const media: NonNullable<Meta["media"]> = m.media ?? b.attachments.map((_, attachment) => ({ attachment }));
    const visible = view === "detail" ? media : media.slice(0, 1);
    const mediaItems: MediaItem[] = [];
    for (const { attachment, poster } of visible) {
      const a = b.attachments[attachment];
      if (!a) continue;
      if (a.type === "image") {
        mediaItems.push({ type: "image", src: mediaSrc(a), width: a.width ?? 4, height: a.height ?? 3, alt: a.alt });
      } else if (a.type === "video") {
        const thumb = poster ? b.attachments.find((image) => image.url === poster) : undefined;
        mediaItems.push({
          type: "video",
          src: mediaSrc(a),
          poster: thumb ? mediaSrc(thumb) : a.poster ?? poster,
          width: a.width,
          height: a.height,
        });
      }
    }
    const metrics: MetricItem[] = [
      ...(m.views ? [{ icon: "eye" as const, value: m.views, label: "views" }] : []),
      ...(b.createdAt ? [{ time: b.createdAt }] : []),
    ];
    return {
      blocks: blocks(
        {
          kind: "header",
          author: {
            name,
            handle: channel,
            url: channel ? `https://t.me/${channel}` : undefined,
            avatar: m.avatar ?? b.creator?.avatar,
          },
          time: view === "detail" ? b.createdAt : undefined,
        },
        b.text && { kind: "text", content: b.text, clamp: view === "card" ? 3 : undefined },
        mediaItems.length > 0 && { kind: "media", items: mediaItems },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
