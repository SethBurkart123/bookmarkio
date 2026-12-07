import { Database } from "bun:sqlite";
import { youtubeCreatedAt } from "../plugins/youtube";
import { paths } from "../src/paths";

using db = new Database(paths.db, { readwrite: true });
const counts = db.transaction(() => {
  const rows = db.query<{ id: string; publishedText: unknown; saved_at: string }, []>(`
    SELECT id, json_extract(doc, '$.meta.publishedText') AS publishedText, saved_at
    FROM bookmarks WHERE plugin = 'youtube' AND json_extract(doc, '$.createdAt') IS NULL
  `).all();
  const update = db.query("UPDATE bookmarks SET doc = json_set(doc, '$.createdAt', ?) WHERE id = ?");
  let updated = 0;
  for (const row of rows) {
    const date = youtubeCreatedAt(row.publishedText, row.saved_at);
    if (!date) continue;
    update.run(date, row.id);
    updated++;
  }
  return { updated, skipped: rows.length - updated };
}).immediate();
console.log(`Updated ${counts.updated}; skipped unparseable ${counts.skipped}`);
