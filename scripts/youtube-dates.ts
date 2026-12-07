import { Database } from "bun:sqlite";
import { youtubeCreatedAt } from "../plugins/youtube";
import { fetchPublic } from "../src/outbound";
import { paths } from "../src/paths";

function watchDate(html: string) {
  let uploadDate: string | null = null;
  new HTMLRewriter().on('meta[itemprop="uploadDate"]', {
    element(el) { uploadDate = el.getAttribute("content"); },
  }).transform(html);
  for (const value of [uploadDate, html.match(/"uploadDate"\s*:\s*"([^"]+)"/)?.[1],
    html.match(/"publishDate"\s*:\s*"([^"]+)"/)?.[1]]) {
    if (!value || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) continue;
    const time = Date.parse(value);
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
}

using db = new Database(paths.db, { readwrite: true });
const publicPage = process.argv.includes("--watch-page");
const missing = "plugin = 'youtube' AND json_extract(doc, '$.createdAt') IS NULL";
const rows = db.query<{ id: string; videoId: string | null; publishedText: unknown; saved_at: string }, []>(`
  SELECT id, json_extract(doc, '$.externalId') AS videoId, json_extract(doc, '$.meta.publishedText') AS publishedText, saved_at
  FROM bookmarks WHERE ${missing} ORDER BY rowid
`).all();
const update = db.query(`UPDATE bookmarks SET doc = json_set(doc, '$.createdAt', ?) WHERE id = ? AND ${missing}`);
let updated = 0, failed = 0, nextRequest = 0;
for (const row of rows) {
  let date;
  if (publicPage && row.videoId) {
    await Bun.sleep(Math.max(0, nextRequest - Date.now()));
    nextRequest = Date.now() + 1000;
    try {
      const res = await fetchPublic("https://www.youtube.com/watch?v=" + encodeURIComponent(row.videoId),
        { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) await res.body?.cancel();
      if (res.status === 429) {
        console.error("Stopped on HTTP 429 at " + row.videoId);
        process.exitCode = 1;
        failed++;
        break;
      }
      if (res.ok) date = watchDate(await res.text());
    } catch (error) {
      console.error(row.videoId, error);
    }
  } else if (!publicPage) {
    date = youtubeCreatedAt(row.publishedText, row.saved_at);
  }
  if (date) updated += update.run(date, row.id).changes;
  else failed++;
}
console.log(`Updated ${updated}; ${publicPage ? "failed" : "skipped unparseable"} ${failed}`);
