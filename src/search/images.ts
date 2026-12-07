import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Bookmark, SearchHit, SearchContext, SearchEngine } from "../contracts";
import type { ImageRequest } from "./images-worker";
import { workerCall } from "./rpc";

// Images per worker call: about a quarter second of CLIP on the worker's two threads, which is the longest a query waits behind the backlog.
const BATCH = 8;

/**
 * A match is at least `floor` similar to the query and `lift` above the query's mean over the library, calibrated on the owner's library:
 * a made-up or non-visual query sits close to every image (lift stops it), a thing no image shows sits close to none (floor stops it).
 */
type Model = { label: string; family: ImageRequest["family"]; dims: number; floor: number; lift: number };

const CLIP = "Xenova/clip-vit-base-patch32";
const MODELS: Record<string, Model> = {
  [CLIP]: { label: "CLIP ViT-B/32", family: "clip", dims: 512, floor: 0.25, lift: 0.09 },
  "Xenova/siglip-base-patch16-224": { label: "SigLIP base", family: "siglip", dims: 768, floor: 0.05, lift: 0.08 },
};
const LARGE_LIBRARY = 100; // images; fewer say too little about a query to hold a match against its mean

type Entry = { hash: string; vecs: Float32Array }; // vecs: dims numbers per readable image, one after another

/** One model's index: per bookmark the hash of its image files and their vectors, in its file; its worker. */
const fileOf = (id: string, dir: string) => join(dir, `${id.replace(/[^\w.-]/g, "_")}.db`);

function open(id: string, dir: string) {
  const model = MODELS[id];
  if (!model) throw new Error(`unknown model ${id}`);
  const db = new Database(fileOf(id, dir), { create: true });
  db.run("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, vecs BLOB NOT NULL)");
  const insert = db.prepare("INSERT OR REPLACE INTO docs (id, hash, vecs) VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM docs WHERE id = ?");

  const entries = new Map<string, Entry>();
  for (const row of db.query<{ id: string; hash: string; vecs: Uint8Array }, []>("SELECT id, hash, vecs FROM docs").all()) {
    entries.set(row.id, { hash: row.hash, vecs: new Float32Array(row.vecs.slice().buffer) });
  }

  const worker = workerCall<ImageRequest, (Float32Array | undefined)[]>(new URL("./images-worker.ts", import.meta.url));
  const embedding = new Map<string, object>(); // the bookmarks being embedded; one removed or fed again meanwhile is not saved

  return {
    async index(bookmarks: Bookmark[], { mediaFile, signal, log }: SearchContext) {
      const todo: { id: string; hash: string; files: string[]; vecs: Float32Array[] }[] = [];
      for (const b of bookmarks) {
        // A video is found by its preview only where the plugin attaches it as an image (YouTube); no frame is ever read.
        const saved = b.attachments.filter((a) => a.type === "image" && a.path);
        const hash = Bun.hash(saved.map((a) => `${a.path} ${a.bytes}`).join("\n")).toString(36);
        if (entries.get(b.id)?.hash !== hash) todo.push({ id: b.id, hash, files: saved.flatMap((a) => mediaFile(a) ?? []), vecs: [] });
      }
      for (const job of todo) embedding.set(job.id, job);

      const save = (job: (typeof todo)[number]) => {
        if (embedding.get(job.id) !== job) return;
        const vecs = new Float32Array(job.vecs.length * model.dims);
        job.vecs.forEach((vec, i) => vecs.set(vec, i * model.dims));
        entries.set(job.id, { hash: job.hash, vecs });
        insert.run(job.id, job.hash, new Uint8Array(vecs.buffer));
      };

      try {
        for (const job of todo) if (!job.files.length) save(job); // recorded, so the next feed skips it
        const queue = todo.flatMap((job) => job.files.map((file, i) => ({ job, file, last: i === job.files.length - 1 })));
        for (let at = 0; at < queue.length && !signal.aborted; at += BATCH) {
          const batch = queue.slice(at, at + BATCH);
          const vecs = await worker.call({ model: id, family: model.family, images: batch.map((image) => image.file) });
          batch.forEach(({ job, last }, i) => {
            if (vecs[i]) job.vecs.push(vecs[i]);
            else log(`skipped an unreadable image of ${job.id}`);
            if (last) save(job);
          });
        }
      } finally {
        for (const job of todo) if (embedding.get(job.id) === job) embedding.delete(job.id);
      }
    },

    async remove(ids: string[]) {
      for (const id of ids) {
        embedding.delete(id);
        entries.delete(id);
        drop.run(id);
      }
    },

    async query(text: string, limit: number): Promise<SearchHit[]> {
      if (!text.trim()) return [];
      const [q] = await worker.call({ model: id, family: model.family, texts: [text.trim()] });
      const best = new Map<string, number>(); // a bookmark is as good as its best image
      let sum = 0;
      let count = 0;
      for (const [id, { vecs }] of entries) {
        for (let at = 0; at < vecs.length; at += model.dims) {
          let s = 0;
          for (let i = 0; i < model.dims; i++) s += q![i]! * vecs[at + i]!;
          sum += s;
          count++;
          if (s > (best.get(id) ?? -1)) best.set(id, s);
        }
      }
      const least = Math.max(model.floor, count < LARGE_LIBRARY ? 0 : sum / count + model.lift);
      const scored: { id: string; score: number }[] = [];
      for (const [id, score] of best) if (score >= least) scored.push({ id, score });
      return scored.sort((a, b) => b.score - a.score).slice(0, limit);
    },

    close() {
      worker.close(); // rejects the batch being embedded
      db.close();
    },
  };
}

// One model open at a time; the others keep their vectors on disk, so switching back embeds nothing.
let current: (ReturnType<typeof open> & { model: string }) | undefined;
function use({ settings, dir }: SearchContext) {
  const model = String(settings.model);
  if (current?.model !== model) {
    const next = open(model, dir);
    current?.close();
    current = { model, ...next };
  }
  return current;
}

/** Finds bookmarks by what their saved pictures show: images are embedded once, the query each time, by one text–image model. */
export const images: SearchEngine = {
  id: "images",
  name: "Images",
  settings: [
    { key: "model", label: "Model", type: "select", reindex: true, default: CLIP, options: Object.entries(MODELS).map(([value, { label }]) => ({ value, label })) },
  ],
  index: (bookmarks, ctx) => use(ctx).index(bookmarks, ctx),
  async remove(ids, ctx) {
    for (const model of Object.keys(MODELS)) {
      if (model === current?.model) await current.remove(ids);
      else if (existsSync(fileOf(model, ctx.dir))) {
        const db = new Database(fileOf(model, ctx.dir));
        try {
          db.run("DELETE FROM docs WHERE id IN (SELECT value FROM json_each(?))", [JSON.stringify(ids)]);
        } finally {
          db.close();
        }
      }
    }
  },
  query: (text, limit, ctx) => use(ctx).query(text, limit),
};
