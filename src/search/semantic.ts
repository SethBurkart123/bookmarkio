import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Bookmark, SearchContext, SearchEngine, SearchHit } from "../contracts";
import type { Request } from "./embed";
import { bodyOf } from "./keyword";
import { workerCall } from "./rpc";

type Entry = { hash: string; offsets: (number | null)[]; vectors: Float32Array };
export const SEMANTIC_BATCH = 32;
const DIMS = 768;
const WINDOW = 2;

export function createSemantic(library?: string[]): SearchEngine {
  const worker = workerCall<Request, { vector: Float32Array; device?: string } | null>(new URL("./embed.ts", import.meta.url));
  async function embed(request: Request, ctx: SearchContext) {
    ctx.signal.throwIfAborted();
    const result = await worker.call(request);
    if (result?.device) ctx.log(`using ${result.device}`);
    return result?.vector;
  }
  const entries = new Map<string, Entry>();
  const fileOf = (dir: string) => join(dir, "embeddinggemma-2.db");
  let db: Database;
  function open(dir: string) {
    // shortcut: use a llama.cpp CPU release for Intel Macs when adding support there.
    if (process.platform === "darwin" && process.arch === "x64") throw new Error("Semantic is not supported on this platform (Intel Mac)");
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

  async function indexBatch(bookmarks: Bookmark[], ctx: SearchContext) {
    const batch = bookmarks.flatMap(b => {
      const body = bodyOf(b);
      const text = `title: ${b.title || "none"} | text: ${body}`;
      const media = b.attachments.filter(a => a.path && a.type !== "other");
      const hash = Bun.hash(JSON.stringify([text, media.map(a => [a.type, a.path, a.bytes])])).toString(36);
      return entries.get(b.id)?.hash === hash ? [] : [{ b, text: b.title || body.trim() ? text : "", hash, media }];
    });
    const texts = batch.map(item => item.text).filter(Boolean);
    const rows = texts.length ? await embed({ texts }, ctx) : undefined;
    let row = 0;
    for (const { b, text, hash, media } of batch) {
      const vectors = text ? [rows!.subarray(row, row + DIMS)] : [];
      row += vectors.length * DIMS;
      const offsets: (number | null)[] = vectors.map(() => null);
      for (const a of media) {
        const file = ctx.mediaFile(a);
        if (!file) continue;
        if (a.type === "video" && !Bun.which("ffmpeg")) continue; // shortcut: video windows require a local ffmpeg.
        for (let at = 0; ; at += WINDOW) {
          const vector = await embed(a.type === "image" ? { image: file } : { video: file, at, seconds: WINDOW }, ctx);
          if (!vector) {
            if (!at) ctx.log(`skipped unreadable ${a.type} of ${b.id}`);
            break;
          }
          vectors.push(vector);
          offsets.push(a.type === "video" ? at : null);
          if (a.type === "image") break;
        }
      }
      ctx.signal.throwIfAborted();
      const packed = new Float32Array(vectors.length * DIMS);
      vectors.forEach((v, i) => packed.set(v, i * DIMS));
      db.query("INSERT OR REPLACE INTO docs VALUES (?, ?, ?, ?)").run(b.id, hash, JSON.stringify(offsets), new Uint8Array(packed.buffer));
      entries.set(b.id, { hash, offsets, vectors: packed });
    }
  }

  return {
    id: "semantic",
    name: "Semantic",
    async index(bookmarks, ctx) {
      const { signal } = ctx;
      open(ctx.dir);
      signal.throwIfAborted();
      signal.addEventListener("abort", worker.close);
      try {
        for (let start = 0; start < bookmarks.length; start += SEMANTIC_BATCH) {
          await indexBatch(bookmarks.slice(start, start + SEMANTIC_BATCH), ctx);
        }
      } finally {
        signal.removeEventListener("abort", worker.close);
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
    async query(text, limit, ctx) {
      open(ctx.dir);
      if (!text.trim() || !entries.size) return [];
      const q = (await embed({ texts: [`task: search result | query: ${text.trim()}`] }, ctx))!;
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
