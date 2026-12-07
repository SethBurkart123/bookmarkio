import { Database } from "bun:sqlite";
import type { Bookmark, SearchIndex } from "../contracts";
import { paths } from "../paths";

const DIMS = 768;
// Padded characters per batch (~4 chars a token): about 150ms of inference, so a query never waits long behind the backlog.
const BATCH_CHARS = 2048;
const MAX_CHARS = 2048; // the worker truncates to 512 tokens

type Entry = { hash: string; text: string; vec?: Float32Array; embedded?: Promise<void> };
type Job = { id: string; entry: Entry; prompt: string; done: PromiseWithResolvers<void> };

export function createSearchIndex(): SearchIndex {
  const db = new Database(paths.searchDb, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, text TEXT NOT NULL, vec BLOB)");
  const insert = db.prepare("INSERT OR REPLACE INTO docs (id, hash, text, vec) VALUES (?, ?, ?, NULL)");
  const saveVec = db.prepare("UPDATE docs SET vec = ? WHERE id = ?");

  const entries = new Map<string, Entry>();
  for (const row of db.query<{ id: string; hash: string; text: string; vec: Uint8Array | null }, []>("SELECT * FROM docs").all()) {
    entries.set(row.id, { hash: row.hash, text: row.text, vec: row.vec ? new Float32Array(row.vec.slice().buffer) : undefined });
  }

  // The worker answers in request order, so replies are matched first-in first-out.
  let worker: Worker | undefined;
  const replies: PromiseWithResolvers<Float32Array>[] = [];
  function embed(texts: string[]): Promise<Float32Array[]> {
    if (!worker) {
      worker = new Worker(new URL("./embed.ts", import.meta.url), { ref: false });
      worker.onmessage = ({ data }) => {
        const reply = replies.shift()!;
        data.error ? reply.reject(new Error(data.error)) : reply.resolve(data.data);
      };
      worker.onerror = (e) => {
        worker = undefined; // the next call starts a fresh one
        replies.splice(0).forEach((r) => r.reject(e));
      };
    }
    const reply = Promise.withResolvers<Float32Array>();
    replies.push(reply);
    worker.postMessage({ texts });
    return reply.promise.then((data) => texts.map((_, i) => data.subarray(i * DIMS, (i + 1) * DIMS)));
  }

  const queue: Job[] = [];
  let draining = false;

  // Batch by padded size, since every text in a batch is padded to the longest one.
  function takeBatch(): Job[] {
    let n = 0;
    let longest = 0;
    while (n < queue.length) {
      longest = Math.max(longest, Math.min(queue[n]!.prompt.length, MAX_CHARS));
      if (n > 0 && (n + 1) * longest > BATCH_CHARS) break;
      n++;
    }
    return queue.splice(0, n);
  }

  async function drain() {
    if (draining) return;
    draining = true;
    while (queue.length) {
      const batch = takeBatch();
      try {
        const vecs = await embed(batch.map((job) => job.prompt));
        batch.forEach((job, i) => {
          // Skip bookmarks removed or changed while this batch was embedding.
          if (entries.get(job.id) === job.entry) {
            job.entry.vec = vecs[i]!;
            saveVec.run(new Uint8Array(vecs[i]!.buffer, vecs[i]!.byteOffset, vecs[i]!.byteLength), job.id);
          }
          job.done.resolve();
        });
      } catch (e) {
        batch.forEach((job) => {
          job.entry.embedded = undefined; // the next upsert retries
          job.done.reject(e);
        });
      }
    }
    draining = false;
  }

  function enqueue(id: string, entry: Entry, prompt: string): Promise<void> {
    const done = Promise.withResolvers<void>();
    queue.push({ id, entry, prompt, done });
    void drain();
    return done.promise;
  }

  return {
    async upsert(b: Bookmark) {
      const body = [b.author, b.text, b.note, b.tags.join(" ")].filter(Boolean).join("\n");
      const prompt = `title: ${b.title || "none"} | text: ${body}`;
      const hash = Bun.hash(prompt).toString(36);
      let entry = entries.get(b.id);
      if (entry?.hash !== hash) {
        entry = { hash, text: `${b.title ?? ""}\n${body}`.toLowerCase() };
        entries.set(b.id, entry);
        insert.run(b.id, hash, entry.text);
      }
      if (entry.vec) return;
      return (entry.embedded ??= enqueue(b.id, entry, prompt));
    },

    async remove(id: string) {
      entries.delete(id);
      db.run("DELETE FROM docs WHERE id = ?", [id]);
    },

    async search(query: string, limit = 50) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      const [q] = await embed([`task: search result | query: ${query.trim()}`]);
      const scored: { id: string; score: number }[] = [];
      for (const [id, e] of entries) {
        // Every query word in the text outranks any purely semantic match (dot products of unit vectors are < 1).
        const keyword = words.every((w) => e.text.includes(w));
        if (!keyword && !e.vec) continue;
        let score = keyword ? 1 : 0;
        if (e.vec) for (let i = 0; i < DIMS; i++) score += q![i]! * e.vec[i]!;
        scored.push({ id, score });
      }
      return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.id);
    },
  };
}
