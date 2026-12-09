import { z } from "zod";
import { metaExport, savedLink } from "./shared/meta-export";

const context = z.object({ name: z.string().optional(), url: z.string().optional() });
const attachment = z.object({ data: z.array(z.object({ external_context: context.optional() })).optional() });
const rows = z.array(z.object({ title: z.string().optional(), timestamp: z.number().optional(), attachments: z.array(attachment).optional() }));
const saved = z.union([z.object({ saves_and_collections_v2: rows }), z.object({ saves_v2: rows }), z.object({ saves: rows })]);

function savedUrl(href?: string) {
  const url = href && URL.parse(href);
  if (url && /(^|\.)facebook\.com$/.test(url.hostname) && url.pathname === "/l.php") return url.searchParams.get("u") ?? undefined;
  return href;
}

export default metaExport("facebook", "Facebook", /(?:^|\/)(?:your_saved_items|saved_items(?:_and_collections)?)(?:_\d+)?\.json$/i, function* (data) {
  const file = saved.parse(data);
  const items = "saves_and_collections_v2" in file ? file.saves_and_collections_v2 : "saves_v2" in file ? file.saves_v2 : file.saves;
  for (const item of items) {
    const folder = /\badded\b.+\bto (.+?)\.?$/i.exec(item.title ?? "")?.[1];
    for (const attachment of item.attachments ?? []) {
      for (const { external_context: link } of attachment.data ?? []) {
        if (link?.url) yield* savedLink(savedUrl(link.url), link.name || item.title, item.timestamp, folder);
      }
    }
  }
});
