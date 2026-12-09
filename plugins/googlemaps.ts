import { platformLink } from "./shared/platform-link";
import { basename, extname } from "node:path";
import { z } from "zod";
import type { Handoff, Plugin } from "../src/contracts";
import { csvRows } from "./shared/csv";
import { exportFiles } from "./shared/export-files";

const savedPlaces = z.object({
  type: z.literal("FeatureCollection"), features: z.array(z.object({
    properties: z.object({
      "Google Maps URL": z.string().optional(), Title: z.string().optional(), Published: z.string().optional(),
      Location: z.object({ "Business Name": z.string().optional(), Address: z.string().optional() }).optional(),
    }),
  })),
});

function* placeList(text: string, list: string): Iterable<Handoff> {
  const rows = csvRows(text);
  let header: string[] | undefined;
  for (const row of rows) {
    if (!header) {
      if (row.includes("URL") && row.includes("Title")) header = row;
      continue;
    }
    const columns = header;
    const field = (name: string) => row[columns.indexOf(name)]?.trim();
    const url = field("URL");
    if (!url || !/^https?:\/\//i.test(url)) continue;
    yield { handoff: true, url, title: field("Title"), folder: [list],
      note: [field("Note"), field("Comment")].filter(Boolean).join("\n") || undefined };
  }
  if (!header) throw new Error("Expected a Takeout Saved list CSV with Title and URL columns.");
}

export default {
  id: "googlemaps", name: "Google Maps", site: "https://maps.google.com",
  async *importFile(name, file) {
    const zip = /\.zip$/i.test(name);
    for await (const member of exportFiles(file, path => zip
      ? /(?:^|\/)(?:Saved\/[^/]+\.csv|Maps \(your places\)\/Saved Places\.json)$/i.test(path)
      : /\.(?:csv|json|geojson)$/i.test(path))) {
      const text = (await member.text()).replace(/^\uFEFF/, "");
      if (/\.csv$/i.test(member.name)) {
        yield* placeList(text, basename(member.name, extname(member.name)));
      } else {
        const data = savedPlaces.parse(JSON.parse(text));
        for (const { properties: p } of data.features) {
          const url = p["Google Maps URL"];
          if (!url || !/^https?:\/\//i.test(url)) continue;
          yield { handoff: true, url, title: p.Title || p.Location?.["Business Name"],
            note: p.Location?.Address, savedAt: p.Published, folder: ["Starred places"] };
        }
      }
    }
  },
  ...platformLink("Google Maps", url => (/^(?:maps\.google\.com|maps\.app\.goo\.gl)$/.test(url.hostname) || (/^(?:www\.)?google\.com$/.test(url.hostname) && /^\/maps(?:\/|$)/.test(url.pathname))) ? "Saved Google Maps location" : undefined),
} satisfies Plugin;
