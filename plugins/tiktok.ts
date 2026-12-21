import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import { parseHTML } from "linkedom";
import { blocks, definePlugin, mediaSrc, type Attachment, type Author, type PublicContext, type TextRun } from "bookmarkio";

export type Meta = {
  kind: "video" | "photo";
  name?: string;
  handle?: string;
  authorAvatar?: string;
  authorVerified?: boolean;
};

type OEmbed = {
  title?: string;
  author_name?: string;
  author_url?: string;
  author_unique_id?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
};

type Hydration = {
  __DEFAULT_SCOPE__?: {
    "webapp.video-detail"?: {
      itemInfo?: {
        itemStruct?: {
          id?: string;
          author?: { nickname?: string; uniqueId?: string; avatarThumb?: string; verified?: boolean };
        };
      };
    };
  };
};

const POST = /^\/@([\w.-]+)\/(video|photo)\/(\d+)/;
const TAG = /(#[\p{L}\p{N}_]+)/u;

function classify(url: URL) {
  const host = url.hostname.replace(/^(www|m)\./, "");
  if (host === "vm.tiktok.com" || host === "vt.tiktok.com" || (host === "tiktok.com" && /^\/t\/\w+/.test(url.pathname))) {
    return { short: true as const };
  }
  if (host === "tiktok.com") {
    const [, user, kind, id] = url.pathname.match(POST) ?? [];
    if (id) return { short: false as const, user: user!, kind: kind as Meta["kind"], id };
  }
}

async function readAuthor(ctx: PublicContext, href: string, id: string) {
  const htmlText = await ctx.text(href);
  const { document } = parseHTML(htmlText);
  const source = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent;
  if (!source) return;
  const data: Hydration = JSON.parse(source);
  const post = data.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
  if (post?.id === id) return post.author;
}

const captionRuns = (text: string): TextRun[] =>
  text.split(TAG).map((s, i) =>
    i % 2 ? { text: s, url: `https://www.tiktok.com/tag/${encodeURIComponent(s.slice(1))}`, tone: "muted" as const } : s,
  );

/** A TikTok video or photo post from its public oEmbed: caption, author and poster. Nothing to sign in to or sync. */
export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://www.tiktok.com/*", "https://m.tiktok.com/*"],
  feeds: [{ id: "likes", name: "Likes" }, { id: "favorites", name: "Favorites" }, { id: "collections", name: "Collections", lists: true }],
  responses: [
    { id: "action", path: "^/api/(commit/item/digg|commit/item/collect|collection/(add_items|remove_items))/?$", method: ["POST"], requestBody: ["item_id", "aweme_id", "item_ids", "collection_id", "type", "action"] },
    { id: "posts", path: "^/api/(recommend|post|item|following|favorite|related)/(item_list|detail)/?$" },
  ],
  setup(cap) {
    function remember(data: unknown) {
      visitRecords(data, v => {
        if (v["webapp.app-context"]?.user?.uniqueId) cap.identify({ handle: v["webapp.app-context"].user.uniqueId });
        if (!v.author?.uniqueId || !/^\d+$/.test(v.id) || !(v.video || v.imagePost)) return;
        const handle = v.author.uniqueId;
        const kind = v.imagePost ? "photo" : "video";
        const url = "https://www.tiktok.com/@" + handle + "/" + kind + "/" + v.id;
        const poster = v.video?.cover ?? v.imagePost?.images?.[0]?.imageURL?.urlList?.[0];
        const feeds = [];
        if (v.digged === true) feeds.push("likes");
        if (v.collected === true) feeds.push("favorites");
        cap.seen({ externalId: v.id, url, text: v.desc ?? "", author: v.author.nickname ?? handle,
          attachments: [...(poster ? [{ type: "image" as const, url: poster }] : []), ...(kind === "video" ? [{ type: "video" as const, url, poster }] : [])],
          meta: { handle, kind, name: v.author.nickname, authorAvatar: v.author.avatarThumb } }, false, feeds);
        return true;
      });
    }
    cap.observe("script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE", el => remember(JSON.parse(el.textContent || "{}")));
    cap.onResponse("posts", r => { if (successful(r)) remember(r.json()); });
    cap.onResponse("action", r => {
      const result = r.json() as Record<string, any>;
      if (!successful(r) || (result?.status_code ?? result?.statusCode) !== 0) return;
      const url = new URL(r.url);
      const req = { ...Object.fromEntries(url.searchParams), ...r.requestJson() as Record<string, string> };
      const list = req.collection_id;
      const feed = list ? "collections/" + list : url.pathname.includes("digg") ? "likes" : "favorites";
      const action = list ? (url.pathname.includes("remove") ? "0" : "1") : String(req.type ?? req.action);
      if (!["0", "1"].includes(action)) return;
      const ids = String(req.aweme_id ?? req.item_id ?? req.item_ids ?? "").match(/\d{5,}/g) ?? [];
      for (const id of ids) {
        if (action === "0") cap.unsave(feed, id);
        else cap.saveRef(feed, id, "https://www.tiktok.com/share/video/" + id);
      }
    });
  },
});

export default definePlugin<Meta>({
  id: "tiktok",
  name: "TikTok",
  site: "https://www.tiktok.com",
  match(url) {
    const c = classify(url);
    if (!c) return;
    return c.short ? true : { externalId: c.id, url: `https://www.tiktok.com/@${c.user}/${c.kind}/${c.id}` };
  },
  async read(url, ctx) {
    const c = classify(url);
    if (!c) return;
    const target = c.short ? await ctx.fetch(url.href, { method: "HEAD" }).then((r) => new URL(r.url), () => undefined) : url;
    const [, user, kind, id] = target?.pathname.match(POST) ?? [];
    if (!id) return ctx.fallback<Meta>({ site: { name: "TikTok" }, meta: { kind: "video" } });
    const href = `https://www.tiktok.com/@${user}/${kind}/${id}`;
    const [o, author] = await Promise.all([
      ctx.json<OEmbed>(`https://www.tiktok.com/oembed?url=${encodeURIComponent(href)}`).catch(() => ({}) as OEmbed),
      readAuthor(ctx, href, id).catch(() => undefined),
    ]);
    const page = !o.title || !o.thumbnail_url ? await ctx.page().catch(() => undefined) : undefined;
    const name = author?.nickname || o.author_name;
    const handle = author?.uniqueId || o.author_unique_id || user;
    const avatar = author?.avatarThumb && /^https:\/\//i.test(author.avatarThumb) ? author.avatarThumb : undefined;
    const verified = typeof author?.verified === "boolean" ? author.verified : undefined;
    const poster = o.thumbnail_url ?? page?.image;
    const width = o.thumbnail_width ?? 540;
    const height = o.thumbnail_height ?? 960;
    const attachments: Attachment[] = [
      ...(poster ? [{ type: "image" as const, url: poster, width, height }] : []),
      ...(kind === "video" ? [{ type: "video" as const, url: href, width, height, poster }] : []),
    ];
    return {
      externalId: id,
      url: href,
      text: o.title ?? page?.description ?? "",
      author: name || user,
      creator: {
        name: name || handle || user!,
        handle,
        url: o.author_url ?? (handle ? `https://www.tiktok.com/@${handle}` : undefined),
        avatar,
        verified,
      },
      site: { name: "TikTok" },
      createdAt: new Date(Number(BigInt(id) >> 32n) * 1000).toISOString(), // the id's top 32 bits are its Unix time
      attachments,
      meta: {
        kind: kind as Meta["kind"],
        name,
        handle,
        ...(avatar && { authorAvatar: avatar }),
        ...(verified !== undefined && { authorVerified: verified }),
      },
    };
  },
  render(b, view) {
    const m = b.meta;
    const poster = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const index = b.attachments.findIndex((a) => a.type === "video");
    const video = index >= 0 ? b.attachments[index] : undefined;
    const author: Author | undefined = b.creator ?? (m.name || m.handle || b.author
      ? {
          name: m.name || b.author || m.handle!,
          handle: m.handle,
          avatar: m.authorAvatar,
          verified: m.authorVerified,
          url: m.handle ? `https://www.tiktok.com/@${m.handle}` : undefined,
        }
      : undefined);
    const isVideo = m.kind === "video" || !!video;
    return {
      blocks: blocks(
        (author || (detail && b.createdAt)) && {
          kind: "header",
          author,
          time: detail ? b.createdAt : undefined,
        },
        b.text && { kind: "text", content: captionRuns(b.text), clamp: view === "card" ? 3 : undefined },
        (poster || video) && {
          kind: "media",
          items: [
            isVideo
              ? {
                  type: "video",
                  src: detail && video?.path ? mediaSrc(video) : undefined,
                  poster: poster ? mediaSrc(poster) : video?.poster,
                  playAttachment: detail && video?.path ? undefined : detail && index >= 0 ? index : "",
                  url: b.url,
                  width: video?.width ?? poster?.width ?? 540,
                  height: video?.height ?? poster?.height ?? 960,
                  portrait: true,
                }
              : {
                  type: "image",
                  src: mediaSrc(poster!),
                  width: poster!.width ?? 540,
                  height: poster!.height ?? 960,
                  portrait: true,
                  url: b.url,
                },
          ],
        },
      ),
    };
  },
});
