import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bookmark, SearchContext } from "../src/contracts";
import { createText } from "../src/search/text";

// A model of its own in a folder of its own, so nothing here touches the search.db other tests share.
const dir = mkdtempSync(join(tmpdir(), "bookmarkest-text-"));
const file = join(dir, "Xenova_all-MiniLM-L6-v2.db");
const ctx: SearchContext = { dir, settings: { model: "Xenova/all-MiniLM-L6-v2" }, log() {}, signal: new AbortController().signal, mediaFile: () => undefined };

const bookmark = (externalId: string, text: string): Bookmark => ({
  id: `text:${externalId}`, accountId: "text", plugin: "test", externalId, url: `https://example.com/${externalId}`, text,
  savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [],
});

// No model runs: the worker answers every batch with what reply returns.
const RealWorker = globalThis.Worker;
afterEach(() => void (globalThis.Worker = RealWorker));
function fakeWorker(reply: (texts: string[]) => object) {
  globalThis.Worker = class {
    onmessage?: (e: { data: object }) => void;
    postMessage({ texts }: { texts: string[] }) {
      queueMicrotask(() => this.onmessage!({ data: reply(texts) }));
    }
  } as any;
}

test("a document write that failed is done by the retry", async () => {
  fakeWorker((texts) => ({ data: new Float32Array(texts.length * 384) }));
  const engine = createText();
  await engine.index([bookmark("first", "numbat")], ctx); // opens the index, so its table exists
  const pangolin = bookmark("locked", "pangolin");
  const lock = new Database(file);
  lock.run("BEGIN IMMEDIATE"); // another writer: the engine's write gets SQLITE_BUSY
  await expect(engine.index([pangolin], ctx)).rejects.toThrow();
  lock.run("ROLLBACK");
  lock.close();

  await engine.index([pangolin], ctx);
  expect(new Database(file).query("SELECT id FROM docs WHERE id = ?").all(pangolin.id)).toEqual([{ id: pangolin.id }]);
  expect((await engine.query("pangolin", 5, ctx)).map((hit) => hit.id)).toEqual([pangolin.id]);
});

test("with the model failing, a bookmark is still found by its exact word", async () => {
  fakeWorker(() => ({ error: "model unavailable" }));
  const engine = createText();
  const axolotl = bookmark("offline", "axolotl");
  await expect(engine.index([axolotl], ctx)).rejects.toThrow("model unavailable");
  expect((await engine.query("axolotl", 5, ctx)).map((hit) => hit.id)).toEqual([axolotl.id]);
});
