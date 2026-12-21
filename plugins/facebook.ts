import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import { definePlugin, exportFiles, platformLink, renderLinkBookmark, savedLink } from "bookmarkio";
import { z } from "zod";
import { socialMediaDetails, socialMediaUrl } from "./shared/social-media";

const MEMBERS = /(?:^|\/)(?:your_saved_items|saved_items(?:_and_collections)?)(?:_\d+)?\.json$/i;

const context = z.object({ name: z.string().optional(), url: z.string().optional() });
const attachment = z.object({ data: z.array(z.object({ external_context: context.optional() })).optional() });
const rows = z.array(z.object({ title: z.string().optional(), timestamp: z.number().optional(), attachments: z.array(attachment).optional() }));
const saved = z.union([z.object({ saves_and_collections_v2: rows }), z.object({ saves_v2: rows }), z.object({ saves: rows })]);

function savedUrl(href?: string) {
  const url = href && URL.parse(href);
  if (url && /(^|\.)facebook\.com$/.test(url.hostname) && url.pathname === "/l.php") return url.searchParams.get("u") ?? undefined;
  return href;
}

const link = platformLink("Facebook", (url) => {
  if (!(url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"))) return;
  if (socialMediaUrl(url)) return /\/reels?\//.test(url.pathname) ? "Facebook reel" : "Facebook post";
  if (/\/(?:posts|permalink)\/[^/]+/.test(url.pathname) || /^\/(?:story|permalink|photo)\.php$/.test(url.pathname)) return "Facebook post";
});

export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://www.facebook.com/*", "https://m.facebook.com/*", "https://facebook.com/*"],
  feeds: [{ id: "saved", name: "Saved" }, { id: "reactions", name: "Reactions" }, { id: "collections", name: "Collections", lists: true }],
  responses: [{ id: "graphql", path: "^/api/graphql/?$", method: ["POST"], requestBody: ["fb_api_req_friendly_name", "operationName", "variables"] }],
  setup(cap) {
    const links = new Map<string, string>();
    function remember(data: unknown) {
      visitRecords(data, v => {
        const href = v.permalink_url ?? v.wwwURL ?? v.url;
        if (typeof href !== "string" || !(v.post_id || v.__typename === "Story")) return;
        const url = URL.parse(href);
        if (!url || !link.match?.(url)) return;
        for (const key of ["fbclid", "__cft__", "__tn__", "ref", "mibextid"]) url.searchParams.delete(key);
        const id = url.href;
        for (const key of [v.id, v.post_id, v.feedback?.id, v.save_info?.savable_id]) if (key) links.set(String(key), id);
        while (links.size > 400) links.delete(links.keys().next().value!);
        const text = v.message?.text ?? v.comet_sections?.content?.story?.message?.text;
        const feeds = [];
        if (v.viewer_save_state === "SAVED" || v.save_info?.viewer_save_state === "SAVED") feeds.push("saved");
        if (v.feedback?.viewer_feedback_reaction_info?.id) feeds.push("reactions");
        if (text || feeds.length) cap.seen({ externalId: id, url: id, text: text || id, author: v.actors?.[0]?.name, partial: true }, false, feeds);
      });
    }
    cap.onResponse("graphql", r => {
      if (!successful(r)) return;
      const req = r.requestJson() as any;
      const op = req?.fb_api_req_friendly_name ?? req?.operationName ?? "";
      const reaction = /FeedbackReactMutation$/i.test(op);
      const save = /(?:un)?save(?:story|collection|item)?mutation$|Collection(Add|Remove)ItemMutation$/i.test(op);
      if (!save && !reaction && !/Feed|Story|Reel|Permalink|Saved|Collection/i.test(op)) return;
      const lines = r.text().replace(/^for \(;;\);/, "").trim().split("\n");
      for (const line of lines) {
        const result = JSON.parse(line);
        if (result.errors?.length || !result.data) return;
        remember(result.data);
      }
      if (!save && !reaction) return;
      const vars = typeof req.variables === "string" ? JSON.parse(req.variables) : req.variables;
      const input = vars?.input;
      if (!input) return;
      const key = input.feedback_id ?? input.savable_id ?? input.story_id ?? input.post_id ?? input.item_id ?? input.id;
      if (!key) return;
      const id = links.get(String(key)) ?? (/^\d+$/.test(key) ? "https://www.facebook.com/" + key : undefined);
      if (!id) return;
      if (input.actor_id) cap.identify({ handle: String(input.actor_id) });
      const feed = reaction ? "reactions" : input.collection_id ? "collections/" + input.collection_id : "saved";
      if (reaction && !("feedback_reaction_id" in input)) return;
      const remove = reaction ? !input.feedback_reaction_id || input.feedback_reaction_id === "0" : /unsave|remove/i.test(op) || input.action === "UNSAVE";
      if (remove) cap.unsave(feed, id);
      else cap.saveRef(feed, id, id);
    });
  },
});

export default definePlugin({
  id: "facebook",
  name: "Facebook",
  site: "https://www.facebook.com/",
  async *importFile(_name, file) {
    for await (const member of exportFiles(file, (path) => MEMBERS.test(path))) {
      const parsed = saved.parse(JSON.parse(await member.text()));
      const items = "saves_and_collections_v2" in parsed ? parsed.saves_and_collections_v2 : "saves_v2" in parsed ? parsed.saves_v2 : parsed.saves;
      for (const item of items) {
        const folder = /\badded\b.+\bto (.+?)\.?$/i.exec(item.title ?? "")?.[1];
        for (const att of item.attachments ?? []) {
          for (const { external_context: ext } of att.data ?? []) {
            if (ext?.url) yield* savedLink(savedUrl(ext.url), ext.name || item.title, item.timestamp, folder);
          }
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
      id: `facebook:${base.externalId}`,
      accountId: "facebook",
      plugin: "facebook",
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
