import type { Reranker } from "../contracts";
import { workerCall } from "./rpc";

const MAX_CHARS = 2048; // the worker truncates to 512 tokens

const worker = workerCall<{ model: string; query: string; texts: string[] }, Float32Array>(new URL("./rerank-worker.ts", import.meta.url));
let loaded: string | undefined;

export const reranker: Reranker = {
  id: "cross-encoder",
  name: "Cross-encoder",
  settings: [
    {
      key: "model",
      label: "Model",
      type: "select",
      default: "Xenova/ms-marco-MiniLM-L-6-v2",
      options: [
        { value: "Xenova/ms-marco-MiniLM-L-6-v2", label: "MiniLM L6" },
        { value: "jinaai/jina-reranker-v1-tiny-en", label: "Jina tiny" },
      ],
    },
  ],
  async rerank(query, candidates, ctx) {
    const model = String(ctx.settings.model);
    if (model !== loaded) worker.close(); // one model in memory at a time
    loaded = model;
    const texts = candidates.map((b) => [b.title, b.author, b.text, b.note].filter(Boolean).join("\n").slice(0, MAX_CHARS));
    const scores = await worker.call({ model, query, texts });
    return candidates.map((b, i) => ({ id: b.id, score: scores[i]! })).sort((a, b) => b.score - a.score);
  },
};
