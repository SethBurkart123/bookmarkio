// Runs the Text engine's embedding model off the main thread: onnxruntime-node blocks the event loop under Bun.
import { AutoModel, AutoTokenizer, mean_pooling, type PreTrainedModel, type PreTrainedTokenizer, type Tensor } from "@huggingface/transformers";

declare const self: Worker;
/** Every request of one worker names the same model. */
export type EmbedRequest = { model: string; texts: string[] };

let ready: Promise<[PreTrainedTokenizer, PreTrainedModel]> | undefined;

// One request at a time, so replies come back in request order.
let chain = Promise.resolve();
self.onmessage = ({ data: { model: id, texts } }: MessageEvent<EmbedRequest>) => {
  chain = chain.then(async () => {
    try {
      const [tokenizer, model] = await (ready ??= Promise.all([AutoTokenizer.from_pretrained(id), AutoModel.from_pretrained(id, { dtype: "q8" })]));
      // shortcut: 512 of the model's tokens keeps any one batch short so queries never wait long; raise if long-text recall matters.
      const inputs = await tokenizer(texts, { padding: true, truncation: true, max_length: 512 });
      const out = await model(inputs);
      // EmbeddingGemma pools by itself; the others are mean-pooled and normalised, as their model cards say.
      const pooled: Tensor = out.sentence_embedding ?? mean_pooling(out.last_hidden_state, inputs.attention_mask).normalize(2, -1);
      postMessage({ data: pooled.data as Float32Array });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
