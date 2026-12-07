import { Database } from "bun:sqlite";
import type { Bookmark, SearchEngine } from "../contracts";
import { paths } from "../paths";
import { workerCall } from "./rpc";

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

const DIMS = 768;

type Entry = { hash: string; vec?: Float32Array; embedded?: Promise<void> };
type Job = { id: string; entry: Entry; prompt: string; done: PromiseWithResolvers<void> };

export function createText(library?: string[]): SearchEngine {
  const db = new Database(paths.searchDb, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, text TEXT NOT NULL, vec BLOB)");
  if (library) db.run("DELETE FROM docs WHERE id NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(library)]);
  const insert = db.prepare("INSERT OR REPLACE INTO docs (id, hash, text, vec) VALUES (?, ?, ?, NULL)");
  const saveVec = db.prepare("UPDATE docs SET vec = ? WHERE id = ?");
  const drop = db.prepare("DELETE FROM docs WHERE id = ?");
  // Word index rebuilt from docs.text on every start (~0.2s), so the file needs no migration.
  db.run(`CREATE VIRTUAL TABLE temp.words USING fts5(id UNINDEXED, text, tokenize="porter unicode61 remove_diacritics 2")`);
  db.run("INSERT INTO words SELECT id, text FROM docs");
  const dropWords = db.prepare("DELETE FROM words WHERE id = ?");
  const addWords = db.prepare("INSERT INTO words VALUES (?, ?)");
  const matching = db.prepare<{ id: string }, [string]>("SELECT id FROM words WHERE words MATCH ?");
  const anyMatch = db.prepare<{}, [string]>("SELECT 1 FROM words WHERE words MATCH ? LIMIT 1");
  // A document and its words are written together or not at all, so a failed write is retried whole.
  const write = db.transaction((id: string, hash: string, text: string, changed: boolean) => {
    if (changed) dropWords.run(id); // a scan of the word index, so only for a changed bookmark
    insert.run(id, hash, text);
    addWords.run(id, text);
  });

  const entries = new Map<string, Entry>();
  for (const row of db.query<{ id: string; hash: string; vec: Uint8Array | null }, []>("SELECT id, hash, vec FROM docs").all()) {
    entries.set(row.id, { hash: row.hash, vec: row.vec ? new Float32Array(row.vec.slice().buffer) : undefined });
  }

  const worker = workerCall<{ texts: string[] }, Float32Array>(new URL("./embed.ts", import.meta.url));
  const embed = (texts: string[]) =>
    worker.call({ texts }).then((data) => texts.map((_, i) => data.subarray(i * DIMS, (i + 1) * DIMS)));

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
          job.entry.embedded = undefined; // the next index retries; until then the bookmark is found by its words
          job.done.reject(e);
        });
      }
    }
    draining = false;
  }

  function enqueue(id: string, entry: Entry, prompt: string): Promise<void> {
    const done = Promise.withResolvers<void>();
    queue.push({ id, entry, prompt, done });
    return done.promise;
  }

  return {
    id: "text",
    name: "Text",
    async index(bookmarks: Bookmark[]) {
      // async: a write that throws fails its own bookmark, and the others are still queued and awaited.
      const embedded = bookmarks.map(async (b) => {
        const body = [b.author, b.text, b.note, b.tags.join(" ")].filter(Boolean).join("\n");
        const prompt = `title: ${b.title || "none"} | text: ${body}`;
        const hash = Bun.hash(prompt).toString(36);
        let entry = entries.get(b.id);
        if (entry?.hash !== hash) {
          write(b.id, hash, `${b.title ?? ""}\n${body}`.toLowerCase(), !!entry);
          entry = { hash }; // only once it is on disk: an unchanged bookmark is never written again
          entries.set(b.id, entry);
        }
        if (entry.vec) return;
        return (entry.embedded ??= enqueue(b.id, entry, prompt));
      });
      void drain(); // once the whole call is queued, so its bookmarks share batches
      await Promise.all(embedded);
    },

    async remove(ids: string[]) {
      for (const id of ids) {
        entries.delete(id);
        drop.run(id);
        dropWords.run(id);
      }
    },

    async query(text: string, limit: number): Promise<{ id: string }[]> {
      const words = text.match(/[\p{L}\p{N}]+/gu); // the tokenizer's words, so none is FTS syntax
      if (!words) return [];
      const [q] = await embed([`task: search result | query: ${text.trim()}`]).catch(() => []); // a failing model leaves the word matches
      const phrase = new Set(matching.all(`"${words.join(" ")}"`).map((r) => r.id));
      const known = anyMatch.get(words.map((w) => `"${w}"`).join(" OR ")) !== null;

      const sims = new Map<string, number>();
      let sum = 0;
      for (const [id, e] of entries) {
        if (!q || !e.vec) continue;
        let s = 0;
        for (let i = 0; i < DIMS; i++) s += q[i]! * e.vec[i]!;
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
      return scored.sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
}
