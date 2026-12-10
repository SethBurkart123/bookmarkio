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
