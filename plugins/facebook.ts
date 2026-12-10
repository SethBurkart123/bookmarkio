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
