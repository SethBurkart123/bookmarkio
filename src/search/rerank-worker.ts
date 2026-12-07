// Runs a cross-encoder off the main thread: onnxruntime-node blocks the event loop under Bun.
import "./cache";
import { AutoModelForSequenceClassification, AutoTokenizer } from "@huggingface/transformers";

declare const self: Worker;
const BATCH = 8;
// Two threads: a query must not take the machine from everything else.
const load = (model: string) =>
  Promise.all([AutoTokenizer.from_pretrained(model), AutoModelForSequenceClassification.from_pretrained(model, { dtype: "q8", session_options: { intraOpNumThreads: 2 } })]);
let ready: ReturnType<typeof load> | undefined; // the first request's model: another model gets a fresh worker

// One request at a time, so replies come back in request order.
let chain = Promise.resolve();
self.onmessage = ({ data: { model, query, texts } }: MessageEvent<{ model: string; query: string; texts: string[] }>) => {
  chain = chain.then(async () => {
    try {
      ready ??= load(model);
      ready.catch(() => (ready = undefined)); // a failed download is tried again on the next request
      const [tokenizer, net] = await ready;
      // A batch is padded to its longest text, so texts of a similar length go together.
      const order = texts.map((_, i) => i).sort((a, b) => texts[a]!.length - texts[b]!.length);
      const scores = new Float32Array(texts.length);
      for (let i = 0; i < order.length; i += BATCH) {
        const batch = order.slice(i, i + BATCH);
        const pairs = { text_pair: batch.map((j) => texts[j]!), padding: true, truncation: true, max_length: 512 };
        const { logits } = await net(await tokenizer(batch.map(() => query), pairs));
        batch.forEach((j, k) => (scores[j] = logits.data[k]));
      }
      postMessage({ data: scores });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
