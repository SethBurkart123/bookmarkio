import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Bookmark, Scored, SearchContext, SearchEngine } from "../contracts";
import { paths } from "../paths";
import type { EmbedRequest } from "./embed";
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

type Model = {
  label: string;
  dims: number;
  floor?: number; // its own FLOOR, where its similarities spread differently from EmbeddingGemma's
  doc(title: string | undefined, body: string): string;
  query(text: string): string;
};

const GEMMA = "onnx-community/embeddinggemma-300m-ONNX";
const MODELS: Record<string, Model> = {
  [GEMMA]: {
    label: "EmbeddingGemma",
    dims: 768,
    doc: (title, body) => `title: ${title || "none"} | text: ${body}`,
    query: (text) => `task: search result | query: ${text}`,
  },
  "Xenova/multilingual-e5-small": {
    label: "Multilingual E5 small",
    dims: 384,
    floor: 0.05, // on 30 synthetic posts the right one centres at 0.06 to 0.08, made-up words at 0.04 at most
    doc: (title, body) => `passage: ${[title, body].filter(Boolean).join("\n")}`,
    query: (text) => `query: ${text}`,
  },
  "Xenova/all-MiniLM-L6-v2": {
    label: "MiniLM L6 (English)",
    dims: 384,
    doc: (title, body) => [title, body].filter(Boolean).join("\n"),
    query: (text) => text,
  },
};

// EmbeddingGemma's vectors stay where they have always been; every other model has the same schema in its own file.
const fileOf = (model: string, dir: string) => (model === GEMMA ? paths.searchDb : join(dir, `${model.replace(/[^\w.-]/g, "_")}.db`));

type Entry = { hash: string; vec?: Float32Array; embedded?: Promise<void> };
type Job = { id: string; entry: Entry; prompt: string; done: PromiseWithResolvers<void> };

/** One model's index: its vectors and words in its file, its worker. */
function open(id: string, file: string) {
  const model = MODELS[id];
  if (!model) throw new Error(`unknown model ${id}`);
  const db = new Database(file, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, text TEXT NOT NULL, vec BLOB)");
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

  const worker = workerCall<EmbedRequest, Float32Array>(new URL("./embed.ts", import.meta.url));
  const embed = (texts: string[]) =>
    worker.call({ model: id, texts }).then((data) => texts.map((_, i) => data.subarray(i * model.dims, (i + 1) * model.dims)));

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
    async index(bookmarks: Bookmark[]) {
      // async: a write that throws fails its own bookmark, and the others are still queued and awaited.
      const embedded = bookmarks.map(async (b) => {
        const body = [b.author, b.text, b.note, b.tags.join(" ")].filter(Boolean).join("\n");
        const prompt = model.doc(b.title, body);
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

    async query(text: string, limit: number): Promise<Scored[]> {
      const words = text.match(/[\p{L}\p{N}]+/gu); // the tokenizer's words, so none is FTS syntax
      if (!words) return [];
      const [q] = await embed([model.query(text.trim())]).catch(() => []); // a failing model leaves the word matches
      const phrase = new Set(matching.all(`"${words.join(" ")}"`).map((r) => r.id));
      const known = anyMatch.get(words.map((w) => `"${w}"`).join(" OR ")) !== null;

      const sims = new Map<string, number>();
      let sum = 0;
      for (const [id, e] of entries) {
        if (!q || !e.vec) continue;
        let s = 0;
        for (let i = 0; i < model.dims; i++) s += q[i]! * e.vec[i]!;
        sims.set(id, s);
        sum += s;
      }
      // Centering on the mean makes one floor mean the same for every query.
      const mean = sims.size ? sum / sims.size : 0;
      const floor = known || sims.size < LARGE_LIBRARY ? (model.floor ?? FLOOR) : FLOOR_UNKNOWN_WORDS;
      const scored: Scored[] = [];
      for (const id of entries.keys()) {
        const s = sims.has(id) ? sims.get(id)! - mean : 0; // not embedded yet: found by its words alone
        if (phrase.has(id)) scored.push({ id, score: s + PHRASE_BONUS });
        else if (s >= floor) scored.push({ id, score: s });
      }
      return scored.sort((a, b) => b.score - a.score).slice(0, limit);
    },

    close() {
      for (const job of queue.splice(0)) job.done.reject(new Error("model changed"));
      worker.close(); // rejects the batch being embedded
      db.close();
    },
  };
}

/** library: every bookmark id; entries for any other id are dropped (a write that raced its account's delete). */
export function createText(library?: string[]): SearchEngine {
  for (const model of library ? Object.keys(MODELS) : []) {
    const file = fileOf(model, join(paths.search, "text"));
    if (!existsSync(file)) continue;
    const db = new Database(file);
    db.run("DELETE FROM docs WHERE id NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(library)]);
    db.close();
  }

  // One model open at a time; the others keep their vectors on disk, so switching back embeds nothing.
  let current: (ReturnType<typeof open> & { model: string }) | undefined;
  function use({ settings, dir }: SearchContext) {
    const model = String(settings.model);
    if (current?.model !== model) {
      const next = open(model, fileOf(model, dir));
      current?.close();
      current = { model, ...next };
    }
    return current;
  }

  return {
    id: "text",
    name: "Text",
    settings: [
      { key: "model", label: "Model", type: "select", reindex: true, default: GEMMA, options: Object.entries(MODELS).map(([value, { label }]) => ({ value, label })) },
    ],
    index: (bookmarks, ctx) => use(ctx).index(bookmarks),
    remove: (ids, ctx) => use(ctx).remove(ids),
    query: (text, limit, ctx) => use(ctx).query(text, limit),
  };
}
