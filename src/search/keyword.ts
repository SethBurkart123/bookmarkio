import { Database } from "bun:sqlite";
import type { Bookmark, SearchEngine } from "../contracts";

export const bodyOf = (b: Bookmark) => [b.author, b.text, b.transcript?.map((c) => c.text).join(" "), b.note, ...b.tags].filter(Boolean).join("\n");

export function createKeyword(): SearchEngine {
  const db = new Database(":memory:");
  db.run(`CREATE VIRTUAL TABLE words USING fts5(id UNINDEXED, text, tokenize="porter unicode61 remove_diacritics 2")`);
  const rows = new Map<string, number>();
  const put = db.prepare("INSERT OR REPLACE INTO words(rowid, id, text) VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM words WHERE rowid = ?");
  const find = db.query<{ id: string }, [string, number]>("SELECT id FROM words WHERE words MATCH ? ORDER BY rank LIMIT ?");
  return {
    id: "keyword",
    name: "Keyword",
    async index(bookmarks) {
      for (const b of bookmarks) {
        const row = put.run(rows.get(b.id) ?? null, b.id, [b.title, bodyOf(b)].join("\n"));
        rows.set(b.id, Number(row.lastInsertRowid));
      }
    },
    async remove(ids) {
      for (const id of ids) {
        if (rows.has(id)) drop.run(rows.get(id)!);
        rows.delete(id);
      }
    },
    async query(text, limit) {
      const words = text.match(/[\p{L}\p{N}]+/gu);
      return words ? find.all(`"${words.join(" ")}"`, limit) : [];
    },
  };
}
