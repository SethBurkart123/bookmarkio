// Runs EmbeddingGemma off the main thread: onnxruntime-node blocks the event loop under Bun.
import { homedir } from "node:os";
import { join } from "node:path";
import { AutoModel, AutoTokenizer, env } from "@huggingface/transformers";

declare const self: Worker;
// The default cache is inside the package, which the app bundle replaces on every install.
env.cacheDir = join(homedir(), "Library/Caches/bookmarkest");
const id = "onnx-community/embeddinggemma-300m-ONNX";
const ready = Promise.all([AutoTokenizer.from_pretrained(id), AutoModel.from_pretrained(id, { dtype: "q8" })]);

// One request at a time, so replies come back in request order.
let chain = Promise.resolve();
self.onmessage = ({ data: { texts } }: MessageEvent<{ texts: string[] }>) => {
  chain = chain.then(async () => {
    try {
      const [tokenizer, model] = await ready;
      // shortcut: 512 of the model's 2048 tokens keeps any one batch short so queries never wait long; raise if long-text recall matters.
      const { sentence_embedding } = await model(await tokenizer(texts, { padding: true, truncation: true, max_length: 512 }));
      postMessage({ data: sentence_embedding.data as Float32Array });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
