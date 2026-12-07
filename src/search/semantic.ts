import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SearchEngine, SearchHit } from "../contracts";
import type { Request } from "./embed";
import { bodyOf } from "./keyword";
import { workerCall } from "./rpc";

type Entry = { hash: string; offsets: (number | null)[]; vectors: Float32Array };
const DIMS = 768;
const WINDOW = 2;

export function createSemantic(library?: string[]): SearchEngine {
  const worker = workerCall<Request, Float32Array | null>(new URL("./embed.ts", import.meta.url));
  const entries = new Map<string, Entry>();
  const fileOf = (dir: string) => join(dir, "embeddinggemma-2.db");
  let db: Database;
  function open(dir: string) {
    if (db) return;
    const connection = new Database(fileOf(dir), { create: true });
    try {
      connection.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT, offsets TEXT, vectors BLOB)");
      if (library) connection.run("DELETE FROM docs WHERE id NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(library)]);
      for (const row of connection.query<{ id: string; hash: string; offsets: string; vectors: Uint8Array }, []>("SELECT * FROM docs").all()) {
        entries.set(row.id, { hash: row.hash, offsets: JSON.parse(row.offsets), vectors: new Float32Array(row.vectors.slice().buffer) });
      }
      db = connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  return {
    id: "semantic",
    name: "Semantic",
    async index(bookmarks, { dir, signal, mediaFile, log }) {
      open(dir);
      for (const b of bookmarks) {
        const body = bodyOf(b);
        const text = `title: ${b.title || "none"} | text: ${body}`;
        const media = b.attachments.filter(a => a.path && a.type !== "other");
        const hash = Bun.hash(JSON.stringify([text, media.map(a => [a.type, a.path, a.bytes])])).toString(36);
        if (entries.get(b.id)?.hash === hash) continue;
        signal.throwIfAborted();
        const vectors = b.title || body.trim() ? [(await worker.call({ text }))!] : [];
        const offsets: (number | null)[] = vectors.map(() => null);
        for (const a of media) {
          const file = mediaFile(a);
          if (!file) continue;
          if (a.type === "video" && !Bun.which("ffmpeg")) continue; // shortcut: video windows require a local ffmpeg.
          for (let at = 0; ; at += WINDOW) {
            signal.throwIfAborted();
            const vector = await worker.call(a.type === "image" ? { image: file } : { video: file, at, seconds: WINDOW });
            if (!vector) {
              if (!at) log(`skipped unreadable ${a.type} of ${b.id}`);
              break;
            }
            vectors.push(vector);
            offsets.push(a.type === "video" ? at : null);
            if (a.type === "image") break;
          }
        }
        signal.throwIfAborted();
        const packed = new Float32Array(vectors.length * DIMS);
        vectors.forEach((v, i) => packed.set(v, i * DIMS));
        db.query("INSERT OR REPLACE INTO docs VALUES (?, ?, ?, ?)").run(b.id, hash, JSON.stringify(offsets), new Uint8Array(packed.buffer));
        entries.set(b.id, { hash, offsets, vectors: packed });
      }
    },
    async remove(ids, { dir }) {
      if (!db && !existsSync(fileOf(dir))) return;
      open(dir);
      for (const id of ids) {
        db.query("DELETE FROM docs WHERE id = ?").run(id);
        entries.delete(id);
      }
    },
    async query(text, limit, { dir }) {
      open(dir);
      if (!text.trim() || !entries.size) return [];
      const q = (await worker.call({ text: `task: search result | query: ${text.trim()}` }))!;
      const hits: (SearchHit & { score: number })[] = [];
      for (const [id, { offsets, vectors }] of entries) {
        let best = -Infinity;
        let at: number | undefined;
        offsets.forEach((seconds, part) => {
          let score = 0;
          for (let i = 0; i < DIMS; i++) score += q[i]! * vectors[part * DIMS + i]!;
          if (score > best) { best = score; at = seconds ?? undefined; }
        });
        if (best >= 0.7) hits.push({ id, at, score: best });
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
}
