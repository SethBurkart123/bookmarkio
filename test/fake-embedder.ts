// Stands in for the model worker, so semantic search runs in milliseconds with no model download.
// A text's vector marks which words it holds; like a real model, only its first 64 words count.
import type { Request } from "../src/search/embed";

const DIMS = 256;
const IGNORED = new Set(["a", "an", "and", "the", "of", "to", "in", "on", "it", "is", "my", "how", "do", "i", "title", "text", "none", "task", "search", "result", "query"]);

export function vectorOf(text: string) {
  const v = new Float32Array(DIMS);
  const words = text.toLowerCase().match(/[a-z]+/g)?.filter(w => !IGNORED.has(w)).slice(0, 64) ?? [];
  for (const w of words) v[Bun.hash.crc32(w) % DIMS] = 1;
  const norm = Math.hypot(...v) || 1;
  return v.map(x => x / norm);
}

/** Replaces globalThis.Worker. media: what an image or video window shows, in words, or null when unreadable. */
export function fakeEmbedder(media: (request: Exclude<Request, { texts: string[] }>) => string | null = () => null) {
  const real = globalThis.Worker;
  const requests: Request[] = [];
  const answer = (r: Request) => {
    if ("texts" in r) {
      const packed = new Float32Array(r.texts.length * DIMS);
      r.texts.forEach((t, i) => packed.set(vectorOf(t), i * DIMS));
      return { vector: packed };
    }
    const shown = media(r);
    return shown === null ? null : { vector: vectorOf(shown) };
  };
  globalThis.Worker = class {
    onmessage?: (e: { data: unknown }) => void;
    postMessage(r: Request) {
      requests.push(r);
      queueMicrotask(() => this.onmessage?.({ data: { data: answer(r) } }));
    }
    terminate() {}
  } as unknown as typeof Worker;
  return { requests, restore: () => void (globalThis.Worker = real) };
}
