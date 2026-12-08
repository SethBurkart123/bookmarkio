import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Bookmark, Moment, SearchContext, SearchEngine, SearchHit } from "../contracts";
import type { Request } from "./embed";
import { DEFAULT_SPEC, type Spec } from "./embedding-model";
import { transcriptCues } from "../transcript";
import { bodyOf, documentText } from "./keyword";
import { workerCall } from "./rpc";

type Entry = { hash: string; offsets: (Moment | number | null)[]; vectors: Float32Array };
export const SEMANTIC_BATCH = 32;
const WINDOW = 2;
// The least cosine score of a match for other models. Low on purpose: too low only adds weak matches, too high finds none.
const HIT = 0.25;
const WINDOW_MARGIN = 0.06;

type ScoredMoment = Moment & { score: number };
function sections(videos: ScoredMoment[][], hit: number) {
  const merged: ScoredMoment[] = [];
  for (const windows of videos) {
    const best = windows.reduce((max, w) => Math.max(max, w.score), -Infinity);
    const cutoff = Math.max(hit, best - WINDOW_MARGIN);
    let last: ScoredMoment | undefined;
    for (const w of windows) {
      if (w.score < cutoff) continue;
      if (last?.end === w.start) {
        last.end = w.end;
        last.score = Math.max(last.score, w.score);
      } else {
        last = { ...w };
        merged.push(last);
      }
    }
  }
  // shortcut: moments omit attachment identity; add it if posts with several saved videos become common.
  return merged.sort((a, b) => b.score - a.score).map(({ start, end }) => ({ start, end }));
}

async function videoDuration(file: string) {
  if (!Bun.which("ffprobe")) return Infinity;
  const proc = Bun.spawn(["ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "v:0",
    "-show_entries", "stream=duration", "-of", "csv=p=0", file], { stdout: "pipe", stderr: "ignore" });
  const seconds = parseFloat(await new Response(proc.stdout).text());
  return await proc.exited === 0 && seconds > 0 ? seconds : Infinity;
}

/** Each model keeps its own index file; the first one's name predates the others. */
export const fileOf = (dir: string, id: string) => join(dir, id === DEFAULT_SPEC.id ? "embeddinggemma-2.db" : `${id.replace("/", "--")}.db`);

/** One model's index. library: every bookmark id, so entries of deleted bookmarks are dropped when it opens. */
export function createSemantic(spec: Spec, library?: string[], onProgress?: (p: { loaded: number; total: number }) => void): SearchEngine & {
  has(id: string): boolean;
  pending(bookmarks: Bookmark[], dir: string): Bookmark[];
  probe(): Promise<void>;
  close(): void;
} {
  const worker = workerCall<Request, { vector: Float32Array; device?: string } | null>(new URL("./embed.ts", import.meta.url), onProgress);
  const gemma = spec.id.includes("embeddinggemma"); // trained with the prompts below
  const hit = spec.media ? 0.7 : HIT; // EmbeddingGemma 2 scores far higher than the text models measured
  async function embed(request: Omit<Request, "model">, ctx: SearchContext) {
    ctx.signal.throwIfAborted();
    const result = await worker.call({ ...request, model: spec } as Request);
    if (result?.device) ctx.log(`using ${result.device}`);
    return result?.vector;
  }
  const entries = new Map<string, Entry>();
  let db: Database | undefined;
  function open(dir: string) {
    // shortcut: use a llama.cpp CPU release for Intel Macs when adding support there.
    if (process.platform === "darwin" && process.arch === "x64") throw new Error("Semantic is not supported on this platform (Intel Mac)");
    if (db) return;
    const connection = new Database(fileOf(dir, spec.id), { create: true });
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

  function input(b: Bookmark) {
    const body = bodyOf(b);
    const text = gemma ? `title: ${b.title || "none"} | text: ${body}` : `${b.title ?? ""}\n${body}`.trim();
    const media = spec.media ? b.attachments.filter(a => a.path && a.type !== "other") : [];
    const passages: ReturnType<typeof transcriptCues> = [];
    for (const cue of transcriptCues(b.transcript)) {
      const last = passages.at(-1);
      if (last && cue.start >= last.start && cue.start - last.start < 20 && cue.start <= last.end + 1) {
        last.text += " " + cue.text;
        last.end = Math.max(last.end, cue.end);
      } else passages.push(cue);
    }
    // The model truncates its input. Give later paragraphs their own vectors so the last page can match.
    const document = documentText(b);
    const base = [text, media.map(a => [a.type, a.path, a.bytes])];
    const hash = Bun.hash(JSON.stringify([...base, ...(passages.length ? [passages] : []), ...(document ? [document] : [])])).toString(36);
    // A pre-passages index already contains the same text and media embeddings.
    const entry = entries.get(b.id);
    const legacy = entry && entry.hash !== hash && entry.hash === Bun.hash(JSON.stringify(base)).toString(36) ? entry : undefined;
    // Keep previously indexed YouTube videos searchable without backfilling caption vectors.
    const current = entry?.hash === hash || Boolean(legacy && b.plugin === "youtube" && !document);
    return { b, text: b.title || body.trim() ? text : "", hash, media, passages, document, legacy, current };
  }

  async function indexBatch(bookmarks: Bookmark[], ctx: SearchContext) {
    const batch = bookmarks.map(input).filter(item => !item.current);
    const texts = batch.filter(item => !item.legacy).map(item => item.text).filter(Boolean);
    const rows = texts.length ? await embed({ texts }, ctx) : undefined;
    const dims = rows ? rows.length / texts.length : 0;
    let row = 0;
    for (const { b, text, hash, media, passages, document, legacy } of batch) {
      const oldWidth = legacy?.offsets.length ? legacy.vectors.length / legacy.offsets.length : 0;
      const vectors = text ? [legacy ? legacy.vectors.subarray(0, oldWidth) : rows!.subarray(row, row + dims)] : [];
      if (text && !legacy) row += dims;
      const offsets: Entry["offsets"] = vectors.map(() => null);
      const chunks: {text: string; offset: Moment | null}[] = passages.map(({text, start, end}) => ({text, offset: {start, end}}));
      for (const [part] of document.matchAll(/[\s\S]{1,1000}(?:\s|$)|[\s\S]{1,1000}/gu)) {
        if (part.trim()) chunks.push({text: part.trim(), offset: null});
      }
      for (let i = 0; i < chunks.length; i += SEMANTIC_BATCH) {
        const group = chunks.slice(i, i + SEMANTIC_BATCH);
        const packed = (await embed({ texts: group.map(c => gemma ? `title: ${b.title || "none"} | text: ${c.text}` : c.text) }, ctx))!;
        const width = packed.length / group.length;
        group.forEach(({ offset }, j) => {
          vectors.push(packed.subarray(j * width, (j + 1) * width));
          offsets.push(offset);
        });
      }
      if (legacy) {
        for (let i = text ? 1 : 0; i < legacy.offsets.length; i++) {
          vectors.push(legacy.vectors.subarray(i * oldWidth, (i + 1) * oldWidth));
          offsets.push(legacy.offsets[i]!);
        }
      }
      for (const a of legacy ? [] : media) {
        const file = ctx.mediaFile(a);
        if (!file) continue;
        if (a.type === "video" && !Bun.which("ffmpeg")) continue; // shortcut: video windows require a local ffmpeg.
        const duration = a.type === "video" ? await videoDuration(file) : Infinity;
        for (let start = 0; start < duration; start += WINDOW) {
          const vector = await embed(a.type === "image" ? { image: file } : { video: file, start, seconds: WINDOW }, ctx);
          if (!vector) {
            if (!start) ctx.log(`skipped unreadable ${a.type} of ${b.id}`);
            break;
          }
          vectors.push(vector);
          offsets.push(a.type === "video" ? { start, end: Math.min(start + WINDOW, duration) } : null);
          if (a.type === "image") break;
        }
      }
      ctx.signal.throwIfAborted();
      const width = vectors[0]?.length ?? 0;
      const packed = new Float32Array(vectors.length * width);
      vectors.forEach((v, i) => packed.set(v, i * width));
      db!.query("INSERT OR REPLACE INTO docs VALUES (?, ?, ?, ?)").run(b.id, hash, JSON.stringify(offsets), new Uint8Array(packed.buffer));
      entries.set(b.id, { hash, offsets, vectors: packed });
    }
  }

  return {
    id: "semantic",
    name: "Semantic",
    has: (id: string) => entries.has(id),
    pending(bookmarks, dir) {
      if (!db && !existsSync(fileOf(dir, spec.id))) return bookmarks;
      open(dir);
      return bookmarks.filter(b => !input(b).current);
    },
    /** Loads the model, downloading it first, and checks that it embeds text. */
    async probe() {
      const vector = (await worker.call({ model: spec, texts: ["probe"] }))?.vector;
      if (!vector?.length || !vector.every(Number.isFinite)) throw new Error(`${spec.id} gives no usable embedding`);
    },
    close() {
      worker.close();
      db?.close();
      db = undefined;
    },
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
      if (!db && !existsSync(fileOf(dir, spec.id))) return;
      open(dir);
      for (const id of ids) {
        db!.query("DELETE FROM docs WHERE id = ?").run(id);
        entries.delete(id);
      }
    },
    async query(text, limit, ctx) {
      open(ctx.dir);
      if (!text.trim() || !entries.size) return [];
      const q = (await embed({ texts: [gemma ? `task: search result | query: ${text.trim()}` : text.trim()] }, ctx))!;
      const dims = q.length;
      const hits: (SearchHit & { score: number })[] = [];
      for (const [id, { offsets, vectors }] of entries) {
        let best = -Infinity;
        const videos: ScoredMoment[][] = [];
        offsets.forEach((offset, part) => {
          let score = 0;
          for (let i = 0; i < dims; i++) score += q[i]! * vectors[part * dims + i]!;
          best = Math.max(best, score);
          if (offset === null) return;
          // Older indexes stored just the start of each two-second window.
          const window = typeof offset === "number" ? { start: offset, end: offset + WINDOW } : offset;
          if (!window.start || !videos.length) videos.push([]);
          videos[videos.length - 1]!.push({ ...window, score });
        });
        if (best >= hit) {
          const moments = sections(videos, hit);
          hits.push({ id, score: best, moments: moments.length ? moments : undefined });
        }
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
}
