import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import { definePlugin, exportFiles, platformLink, renderLinkBookmark, savedLink } from "bookmarkio";
import { z } from "zod";
import { socialMediaDetails, socialMediaUrl } from "./shared/social-media";

const MEMBERS = /(?:^|\/)saved_(?:posts|collections)(?:_\d+)?\.json$/i;

const field = z.object({ href: z.string().optional(), value: z.string().optional(), timestamp: z.number().optional() });
const rows = z.array(z.object({ title: z.string().optional(), string_map_data: z.record(z.string(), field) }));
const saved = z.union([z.object({ saved_saved_media: rows }), z.object({ saved_saved_collections: rows })]);

function postUrl(href?: string) {
  const url = href && URL.parse(href);
  if (!url || !/(^|\.)instagram\.com$/i.test(url.hostname)) return;
  url.searchParams.delete("igsh");
  return url.href;
}

const link = platformLink("Instagram", (url) => {
  if (!(url.hostname === "instagram.com" || url.hostname.endsWith(".instagram.com"))) return;
  if (socialMediaUrl(url)) return /\/reels?\//.test(url.pathname) ? "Instagram reel" : "Instagram post";
});

function shortcode(pk: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let code = "";
  for (let n = BigInt(pk); n; n >>= 6n) code = alphabet[Number(n & 63n)] + code;
  return code;
}

export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://www.instagram.com/*", "https://instagram.com/*"],
  feeds: [{ id: "saved", name: "Saved" }, { id: "likes", name: "Likes" }, { id: "collections", name: "Collections", lists: true }],
  responses: [
    { id: "media", path: "^/api/v1/media/\\d+(?:_\\d+)?/(?:un)?(?:like|save)/?$", method: ["POST"], requestBody: ["fb_api_req_friendly_name", "operationName", "variables", "added_collection_ids", "removed_collection_ids"] },
    { id: "posts", path: "^/api/v1/(feed|clips|media|discover)/" },
    { id: "graphql", path: "^/(api/graphql|graphql/query)/?$", method: ["POST"], requestBody: ["fb_api_req_friendly_name", "operationName", "variables", "added_collection_ids", "removed_collection_ids"] },
  ],
  setup(cap) {
    const links = new Map<string, string>();
    function permalink(code: string, reel: boolean) {
      const url = "https://www.instagram.com/" + (reel ? "reel" : "p") + "/" + code + "/";
      links.set(code, url);
      if (links.size > 100) links.delete(links.keys().next().value!);
      return url;
    }
    function remember(data: unknown, saved = false) {
      visitRecords(data, v => {
        if (v.viewer?.username) cap.identify({ handle: v.viewer.username, name: v.viewer.full_name });
        const code = v.code ?? v.shortcode;
        const user = v.user ?? v.owner;
        if (!user?.username || typeof code !== "string" || !/^[\w-]+$/.test(code)) return;
        const url = permalink(code, v.product_type === "clips");
        const text = v.caption?.text ?? v.edge_media_to_caption?.edges?.[0]?.node?.text ?? "";
        const attachments = [];
        for (const part of v.carousel_media ?? [v]) {
          const poster = part.image_versions2?.candidates?.[0]?.url ?? part.display_url;
          const video = part.video_versions?.[0]?.url ?? part.video_url;
          if (poster) attachments.push({ type: "image" as const, url: poster });
          if (video) attachments.push({ type: "video" as const, url: video, poster });
        }
        const feeds = [];
        if (saved || v.has_viewer_saved === true || v.viewer_has_saved === true) feeds.push("saved");
        if (v.has_liked === true || v.viewer_has_liked === true) feeds.push("likes");
        for (const collection of v.saved_collection_ids ?? []) feeds.push("collections/" + collection);
        cap.seen({ externalId: url, url, author: user.username, text, attachments,
          meta: { authorHandle: user.username, authorAvatar: user.profile_pic_url, authorVerified: user.is_verified } }, false, feeds);
        return true;
      });
    }
    cap.observe('script[type="application/json"]', el => {
      const text = el.textContent;
      if (text?.includes('"shortcode"') || text?.includes('"image_versions2"')) remember(JSON.parse(text));
    });
    cap.observe('article a[href*="/p/"], article a[href*="/reel/"]', el => {
      const m = el.getAttribute("href")?.match(/\/(p|reel)\/([\w-]+)/);
      const article = el.closest("article");
      if (!m || !article) return;
      const url = permalink(m[2]!, m[1] === "reel");
      const poster = article.querySelector("video")?.poster ?? article.querySelector('img[srcset]')?.getAttribute("src");
      cap.visible({ externalId: url, url, text: article.querySelector("h1, [dir=auto]")?.textContent ?? url, partial: true,
        attachments: poster ? [{ type: "image", url: poster }] : [] }, article);
    });
    function change(action: string, pk: unknown, list?: string) {
      const id = String(pk).split("_")[0]!;
      if (!/^\d{1,25}$/.test(id)) return;
      const code = shortcode(id);
      const url = links.get(code) ?? permalink(code, false);
      const feed = list ? "collections/" + list : action.endsWith("like") ? "likes" : "saved";
      if (action.startsWith("un")) cap.unsave(feed, url);
      else cap.saveRef(feed, url, url);
    }
    cap.onResponse("posts", r => {
      if (!successful(r)) return;
      const data = r.json() as { items?: unknown[] };
      if (new URL(r.url).pathname === "/api/v1/feed/saved/" && Array.isArray(data?.items)) {
        for (const row of data.items as any[]) remember(row.media ?? row, true);
      } else remember(data);
    });
    cap.onResponse("media", r => {
      const match = new URL(r.url).pathname.match(/media\/(\d+)(?:_\d+)?\/(\w+)/);
      if (!match || !successful(r) || (r.json() as any)?.status !== "ok") return;
      change(match[2]!, match[1]);
      const req = r.requestJson() as any;
      for (const list of String(req?.added_collection_ids ?? "").match(/\d+/g) ?? []) change("save", match[1], list);
      for (const list of String(req?.removed_collection_ids ?? "").match(/\d+/g) ?? []) change("unsave", match[1], list);
    });
    cap.onResponse("graphql", r => {
      const data = (r.json() as any)?.data;
      if (!data || !successful(r)) return;
      const req = r.requestJson() as any;
      const op = String(req?.fb_api_req_friendly_name ?? req?.operationName ?? "");
      const action = op.match(/(?:media|post)(unlike|like|unsave|save)mutation$/i)?.[1] ?? op.match(/(?:use|^)(unlike|like|unsave|save)(?:media|post)mutation$/i)?.[1];
      if (!action) return remember(data);
      const vars = typeof req.variables === "string" ? JSON.parse(req.variables) : req.variables;
      change(action.toLowerCase(), vars?.media_id ?? vars?.input?.media_id ?? vars?.id);
    });
  },
});

export default definePlugin({
  id: "instagram",
  name: "Instagram",
  site: "https://www.instagram.com/",
  async *importFile(_name, file) {
    for await (const member of exportFiles(file, (path) => MEMBERS.test(path))) {
      const parsed = saved.parse(JSON.parse(await member.text()));
      if ("saved_saved_media" in parsed) {
        for (const { title, string_map_data } of parsed.saved_saved_media) {
          const item = Object.values(string_map_data).find((f) => f.href);
          if (item) yield* savedLink(postUrl(item.href), title, item.timestamp);
        }
      } else {
        let folder: string | undefined;
        for (const { string_map_data: fields } of parsed.saved_saved_collections) {
          if (fields["Creation Time"]) folder = fields.Name?.value;
          else if (fields["Added Time"]) yield* savedLink(postUrl(fields.Name?.href), fields.Name?.value, fields["Added Time"].timestamp, folder);
        }
      }
    }
  },
  match: link.match,
  async read(url, ctx) {
    const base = await link.read!(url, ctx);
    if (!base) return;
    const details = await socialMediaDetails({
      ...base,
      id: `instagram:${base.externalId}`,
      accountId: "instagram",
      plugin: "instagram",
      savedAt: "",
      attachments: base.attachments ?? [],
      meta: base.meta ?? {},
      collections: [],
      tags: [],
    }).catch(() => undefined);
    return details
      ? {
          ...base,
          ...details,
          externalId: base.externalId,
          url: base.url,
          text: details.text ?? base.text,
          meta: { ...base.meta, ...details.meta },
        }
      : base;
  },
  enrich(b, _ctx) {
    return socialMediaDetails(b);
  },
  render: renderLinkBookmark,
});
