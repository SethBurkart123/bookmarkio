import { Database } from "bun:sqlite";
import type { Bookmark, Moment, SearchEngine } from "../contracts";
import { transcriptCues } from "../transcript";

export const bodyOf = (b: Bookmark) => [b.author, b.text, b.transcript?.map((c) => c.text).join(" "), b.note, ...b.tags].filter(Boolean).join("\n");

export const documentText = (b: Bookmark) => [b.article?.markdown, b.pdf?.text].filter(Boolean).join("\n");

export function createKeyword(): SearchEngine {
  const db = new Database(":memory:");
  db.run(`CREATE VIRTUAL TABLE words USING fts5(id UNINDEXED, text, tokenize="porter unicode61 remove_diacritics 2")`);
  db.run(`CREATE VIRTUAL TABLE cues USING fts5(start UNINDEXED, end UNINDEXED, text, tokenize="porter unicode61 remove_diacritics 2")`);
  const addCue = db.prepare("INSERT INTO cues VALUES (?, ?, ?)");
  const dropCue = db.prepare("DELETE FROM cues WHERE rowid BETWEEN ? AND ?");
  const ranges = new Map<string, [number, number]>();
  function clearCues(id: string) {
    const range = ranges.get(id);
    if (range) dropCue.run(...range);
    ranges.delete(id);
  }
  const moments = db.query<Moment, [string, number, number]>("SELECT start, end FROM cues WHERE cues MATCH ? AND rowid BETWEEN ? AND ? ORDER BY rank, start");
  const rows = new Map<string, number>();
  const put = db.prepare("INSERT OR REPLACE INTO words(rowid, id, text) VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM words WHERE rowid = ?");
  const find = db.query<{ id: string }, [string, number]>("SELECT id FROM words WHERE words MATCH ? ORDER BY rank LIMIT ?");
  return {
    id: "keyword",
    name: "Keyword",
    async index(bookmarks) {
      for (const b of bookmarks) {
        clearCues(b.id);
        let first = 0;
        let last = 0;
        for (const cue of transcriptCues(b.transcript)) {
          last = Number(addCue.run(cue.start, cue.end, cue.text).lastInsertRowid);
          first ||= last;
        }
        if (first) ranges.set(b.id, [first, last]);
        const row = put.run(rows.get(b.id) ?? null, b.id, [b.title, bodyOf(b), documentText(b)].join("\n"));
        rows.set(b.id, Number(row.lastInsertRowid));
      }
    },
    async remove(ids) {
      for (const id of ids) {
        clearCues(id);
        if (rows.has(id)) drop.run(rows.get(id)!);
        rows.delete(id);
      }
    },
    async query(text, limit) {
      const terms = [];
      for (const [part, phrase] of text.matchAll(/"([^"]*)"?|[\p{L}\p{N}]+/gu)) {
        const words = (phrase ?? part).match(/[\p{L}\p{N}]+/gu);
        if (words) terms.push(`"${words.join(" ")}"`);
      }
      if (!terms.length) return [];
      const query = terms.join(" AND ");
      return find.all(query, limit).map(hit => {
        const range = ranges.get(hit.id);
        const matches = range ? moments.all(query, ...range) : [];
        return matches.length ? { ...hit, moments: matches } : hit;
      });
    },
  };
}
