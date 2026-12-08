import { db, store } from "./store";
import type { Rediscovered, SearchIndex } from "./contracts";

import { suggestTags, type Row, type Suggestion } from "../sync-server/tag-suggestions";
export type { Suggestion } from "../sync-server/tag-suggestions";

export async function suggestions(index: SearchIndex): Promise<Suggestion[]> {
  const rows = db
    .query<Row, []>(
      `SELECT id, coalesce(doc->>'$.title','') title,
    substr(doc->>'$.text',1,1600) text, coalesce(doc->>'$.tags','[]') tags FROM bookmarks`,
    )
    .all();
  return suggestTags(rows, Object.keys(store.setting("tags", {})), index.semanticMatches?.bind(index));
}

db.run(
  "CREATE TABLE IF NOT EXISTS bookmark_visits (id TEXT PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE, visited INTEGER NOT NULL)",
);
export function visit(id: string) {
  db.query("INSERT OR REPLACE INTO bookmark_visits SELECT id,? FROM bookmarks WHERE id=?").run(Date.now(), id);
}
export function rediscover(seed: string) {
  const now = new Date();
  const cutoff = now.getTime() - 30 * 86400_000;
  const rows = db
    .query<{ id: string; eligible_since: string }, [string, number]>(
      `SELECT b.id, min(b.saved_at, coalesce(b.doc->>'$.createdAt', b.saved_at)) AS eligible_since
    FROM bookmarks b LEFT JOIN bookmark_visits v ON v.id=b.id WHERE eligible_since < ? AND NOT coalesce(b.doc->>'$.archived',0) AND (v.visited IS NULL OR v.visited < ?)`,
    )
    .all(new Date(cutoff).toISOString(), cutoff);
  const anniversary = now.toISOString().slice(5, 10);
  const preview = db.query<Rediscovered, [string]>("SELECT id,plugin,saved_at AS savedAt,doc->>'$.url' AS url,doc->>'$.title' AS title,substr(doc->>'$.text',1,280) AS text FROM bookmarks WHERE id=?");
  return rows
    .map((r) => ({ id: r.id, anniversary: r.eligible_since.slice(5, 10) === anniversary, order: Bun.hash(seed + "\n" + r.id) }))
    .sort((a, b) => Number(b.anniversary) - Number(a.anniversary) || (a.order < b.order ? -1 : 1))
    .slice(0, 12)
    .map((r) => preview.get(r.id)!);
}
