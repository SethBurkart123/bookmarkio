import { db, store } from "./store";
import type { Rediscovered, SearchIndex } from "./contracts";

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#-]{1,}/gu) ?? []);
type Row = { id: string; title: string; text: string; tags: string };
export type Suggestion = { id: string; title: string; tag: string; score: number };

export async function suggestions(index: SearchIndex): Promise<Suggestion[]> {
  const rows = db
    .query<Row, []>(
      `SELECT id, coalesce(doc->>'$.title','') title,
    substr(doc->>'$.text',1,1600) text, coalesce(doc->>'$.tags','[]') tags FROM bookmarks`,
    )
    .all();
  const profiles = new Map<string, Map<string, number>>();
  const frequency = new Map<string, number>();
  for (const row of rows) {
    const terms = words(row.title + " " + row.text);
    for (const word of terms) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    for (const tag of JSON.parse(row.tags) as string[]) {
      const profile = profiles.get(tag) ?? new Map<string, number>();
      for (const word of terms) profile.set(word, (profile.get(word) ?? 0) + 1);
      profiles.set(tag, profile);
    }
  }
  for (const tag of Object.keys(store.setting("tags", {}))) if (!profiles.has(tag)) profiles.set(tag, new Map());
  const candidates = rows.filter((r) => r.tags === "[]");
  if (!candidates.length || !profiles.size) return [];
  const scores = new Map<string, Suggestion>();
  const offer = (r: Row, tag: string, score: number) => {
    if (score > (scores.get(r.id)?.score ?? 0)) scores.set(r.id, { id: r.id, title: r.title || r.text.slice(0, 100) || r.id, tag, score });
  };
  const idf = (word: string) => Math.log(1 + rows.length / (frequency.get(word) ?? 1));
  const inverted = new Map<string, [string, number][]>();
  for (const [tag, profile] of profiles) {
    for (const word of words(tag)) profile.set(word, (profile.get(word) ?? 0) + 3);
    const weights = [...profile].map(([word, n]) => [word, Math.log1p(n) * idf(word)] as const);
    const norm = Math.sqrt(weights.reduce((s, [, w]) => s + w * w, 0));
    for (const [word, w] of weights) {
      const matches = inverted.get(word) ?? [];
      matches.push([tag, w / norm]);
      inverted.set(word, matches);
    }
  }
  for (const row of candidates) {
    const terms = words(row.title + " " + row.text);
    const total = new Map<string, number>();
    let sum = 0;
    for (const word of terms) {
      const w = idf(word);
      sum += w * w;
      for (const [tag, weight] of inverted.get(word) ?? []) total.set(tag, (total.get(tag) ?? 0) + w * weight);
    }
    for (const [tag, dot] of total) {
      const score = dot / Math.sqrt(sum);
      if (score >= 0.2) offer(row, tag, score);
    }
  }
  if (index.semanticMatches) {
    const byId = new Map(candidates.map((r) => [r.id, r]));
    for (const tag of profiles.keys()) {
      const hits = await index.semanticMatches(tag, 12);
      hits.forEach(({ id }, rank) => {
        const row = byId.get(id);
        if (row) offer(row, tag, 0.5 / (1 + rank / 10));
      });
    }
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 100);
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
    .query<{ id: string; saved_at: string }, [string, number]>(
      `SELECT b.id,b.saved_at FROM bookmarks b LEFT JOIN bookmark_visits v ON v.id=b.id
    WHERE b.saved_at < ? AND NOT coalesce(b.doc->>'$.archived',0) AND (v.visited IS NULL OR v.visited < ?)`,
    )
    .all(new Date(cutoff).toISOString(), cutoff);
  const anniversary = now.toISOString().slice(5, 10);
  const preview = db.query<Rediscovered, [string]>("SELECT id,plugin,doc->>'$.url' AS url,doc->>'$.title' AS title FROM bookmarks WHERE id=?");
  return rows
    .map((r) => ({ id: r.id, anniversary: r.saved_at.slice(5, 10) === anniversary, order: Bun.hash(seed + "\n" + r.id) }))
    .sort((a, b) => Number(b.anniversary) - Number(a.anniversary) || (a.order < b.order ? -1 : 1))
    .slice(0, 7)
    .map((r) => preview.get(r.id)!);
}
