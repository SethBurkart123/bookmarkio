import { z } from "zod";
import { metaExport, savedLink } from "./shared/meta-export";

const field = z.object({ href: z.string().optional(), value: z.string().optional(), timestamp: z.number().optional() });
const rows = z.array(z.object({ title: z.string().optional(), string_map_data: z.record(z.string(), field) }));
const saved = z.union([z.object({ saved_saved_media: rows }), z.object({ saved_saved_collections: rows })]);

function postUrl(href?: string) {
  const url = href && URL.parse(href);
  if (!url || !/(^|\.)instagram\.com$/i.test(url.hostname)) return;
  url.searchParams.delete("igsh");
  return url.href;
}

export default metaExport("instagram", "Instagram", /(?:^|\/)saved_(?:posts|collections)(?:_\d+)?\.json$/i, function* (data) {
  const file = saved.parse(data);
  if ("saved_saved_media" in file) {
    for (const { title, string_map_data } of file.saved_saved_media) {
      const link = Object.values(string_map_data).find(field => field.href);
      if (link) yield* savedLink(postUrl(link.href), title, link.timestamp);
    }
  } else {
    let folder: string | undefined;
    for (const { string_map_data: fields } of file.saved_saved_collections) {
      if (fields["Creation Time"]) folder = fields.Name?.value;
      else if (fields["Added Time"]) yield* savedLink(postUrl(fields.Name?.href), fields.Name?.value, fields["Added Time"].timestamp, folder);
    }
  }
});
