import { platformLink } from "./shared/platform-link";
import type { Plugin } from "../src/contracts";
import { parseNetscape } from "./shared/bookmark-file";
import { csvRecords } from "./shared/csv";

export default {
  id: "raindrop", name: "Raindrop.io", site: "https://raindrop.io/",
  async *importFile(name, file) {
    const content = await file.text();
    if (/\.html?$/i.test(name)) {
      if (!/NETSCAPE-Bookmark-file|<dl\b/i.test(content)) throw new Error("Expected a Raindrop bookmark HTML export");
      for (const { url, title, folder, addedAt, tags } of parseNetscape(content))
        yield { handoff: true, url, title, folder, savedAt: addedAt, tags };
    } else if (/\.txt$/i.test(name)) {
      for (const line of content.split(/\r?\n/)) {
        const url = line.trim();
        if (/^https?:\/\//i.test(url) && URL.canParse(url)) yield { handoff: true, url };
      }
    } else {
      for (const row of csvRecords(content, ["url", "title"])) {
        const url = row.url!.trim();
        if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) continue;
        const created = Date.parse(row.created ?? "");
        yield {
          handoff: true, url, title: row.title, note: row.note || undefined,
          folder: (row.folder ?? "").split(/\s+\/\s+/).filter(Boolean),
          tags: (row.tags ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
          savedAt: Number.isFinite(created) ? new Date(created).toISOString() : undefined,
        };
      }
    }
  },
  ...platformLink("Raindrop.io", url => /^(?:app\.)?raindrop\.io$/.test(url.hostname) && url.pathname !== "/" ? "Raindrop.io collection or bookmark" : undefined),
} satisfies Plugin;
