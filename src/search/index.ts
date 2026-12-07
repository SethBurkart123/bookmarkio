import { Database } from "bun:sqlite";
import type { Bookmark, SearchIndex } from "../contracts";
import { paths } from "../paths";

const DIMS = 768;
// Padded characters per batch (~4 chars a token): about 150ms of inference, so a query never waits long behind the backlog.
const BATCH_CHARS = 2048;
const MAX_CHARS = 2048; // the worker truncates to 512 tokens
// Floors on similarity minus the query's mean similarity over the library, calibrated on the owner's library:
// among thousands of posts made-up words reach 0.27 by chance, so a query sharing no word with a large library
// needs a clearer semantic match. A small library has few chances and too few words to judge a query by.
const FLOOR = 0.18;
const FLOOR_UNKNOWN_WORDS = 0.3;
const LARGE_LIBRARY = 100; // below this, at most 5% of made-up queries clear FLOOR
const PHRASE_BONUS = 0.1; // the query's words in order: an entity or a remembered phrase

type Entry = { hash: string; vec?: Float32Array; embedded?: Promise<void> };
type Job = { id: string; entry: Entry; prompt: string; done: PromiseWithResolvers<void> };

/** library: every bookmark id; entries for any other id are dropped (a write that raced its account's delete). */
export function createSearchIndex(library?: string[]): SearchIndex {
  const db = new Database(paths.searchDb, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, text TEXT NOT NULL, vec BLOB)");
  if (library) db.run("DELETE FROM docs WHERE id NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(library)]);
  const insert = db.prepare("INSERT OR REPLACE INTO docs (id, hash, text, vec) VALUES (?, ?, ?, NULL)");
  const saveVec = db.prepare("UPDATE docs SET vec = ? WHERE id = ?");
  // Word index rebuilt from docs.text on every start (~0.2s), so search.db needs no migration.
  db.run(`CREATE VIRTUAL TABLE temp.words USING fts5(id UNINDEXED, text, tokenize="porter unicode61 remove_diacritics 2")`);
  db.run("INSERT INTO words SELECT id, text FROM docs");
  const dropWords = db.prepare("DELETE FROM words WHERE id = ?");
  const addWords = db.prepare("INSERT INTO words VALUES (?, ?)");
  const matching = db.prepare<{ id: string }, [string]>("SELECT id FROM words WHERE words MATCH ?");
  const anyMatch = db.prepare<{}, [string]>("SELECT 1 FROM words WHERE words MATCH ? LIMIT 1");

  const entries = new Map<string, Entry>();
  for (const row of db.query<{ id: string; hash: string; vec: Uint8Array | null }, []>("SELECT id, hash, vec FROM docs").all()) {
    entries.set(row.id, { hash: row.hash, vec: row.vec ? new Float32Array(row.vec.slice().buffer) : undefined });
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
  let failing = false; // logs a model failure once, not once per batch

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
        failing = false;
        batch.forEach((job, i) => {
          // Skip bookmarks removed or changed while this batch was embedding.
          if (entries.get(job.id) === job.entry) {
            job.entry.vec = vecs[i]!;
            saveVec.run(new Uint8Array(vecs[i]!.buffer, vecs[i]!.byteOffset, vecs[i]!.byteLength), job.id);
          }
          job.done.resolve();
        });
      } catch (e) {
        if (!failing) console.error(`search: embedding failed, bookmarks stay found by their words until the next upsert retries: ${e}`);
        failing = true;
        batch.forEach((job) => {
          job.entry.embedded = undefined; // the next upsert retries
          job.done.resolve();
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
        const text = `${b.title ?? ""}\n${body}`.toLowerCase();
        if (entry) dropWords.run(b.id); // a scan of the word index, so only for a changed bookmark
        entry = { hash };
        entries.set(b.id, entry);
        insert.run(b.id, hash, text);
        addWords.run(b.id, text);
      }
      if (entry.vec) return;
      return (entry.embedded ??= enqueue(b.id, entry, prompt));
    },

    async remove(id: string) {
      entries.delete(id);
      db.run("DELETE FROM docs WHERE id = ?", [id]);
      dropWords.run(id);
    },

    async search(query: string, limit = 50) {
      const words = query.match(/[\p{L}\p{N}]+/gu); // the tokenizer's words, so none is FTS syntax
      if (!words) return [];
      const [q] = await embed([`task: search result | query: ${query.trim()}`]);
      const phrase = new Set(matching.all(`"${words.join(" ")}"`).map((r) => r.id));
      const known = anyMatch.get(words.map((w) => `"${w}"`).join(" OR ")) !== null;

      const sims = new Map<string, number>();
      let sum = 0;
      for (const [id, e] of entries) {
        if (!e.vec) continue;
        let s = 0;
        for (let i = 0; i < DIMS; i++) s += q![i]! * e.vec[i]!;
        sims.set(id, s);
        sum += s;
      }
      // Centering on the mean makes one floor mean the same for every query.
      const mean = sims.size ? sum / sims.size : 0;
      const floor = known || sims.size < LARGE_LIBRARY ? FLOOR : FLOOR_UNKNOWN_WORDS;
      const scored: { id: string; score: number }[] = [];
      for (const id of entries.keys()) {
        const s = sims.has(id) ? sims.get(id)! - mean : 0; // not embedded yet: found by its words alone
        if (phrase.has(id)) scored.push({ id, score: s + PHRASE_BONUS });
        else if (s >= floor) scored.push({ id, score: s });
      }
      return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.id);
    },
  };
}
