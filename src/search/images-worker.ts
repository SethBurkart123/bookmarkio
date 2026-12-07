// Runs the Images engine's text–image model off the main thread: onnxruntime-node blocks the event loop under Bun.
import "./cache";
import {
  AutoProcessor, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage, SiglipTextModel, SiglipVisionModel,
  type Tensor,
} from "@huggingface/transformers";

declare const self: Worker;
/** images: absolute paths. Every request names the same model. The reply has one unit vector per text or image, undefined for an image that cannot be read. */
export type ImageRequest = { model: string; family: keyof typeof FAMILIES } & ({ texts: string[] } | { images: string[] });

// SigLIP was trained on text padded to its full 64 tokens; CLIP pads to the longest.
const FAMILIES = {
  clip: { Text: CLIPTextModelWithProjection, Vision: CLIPVisionModelWithProjection, padding: true },
  siglip: { Text: SiglipTextModel, Vision: SiglipVisionModel, padding: "max_length" },
} as const;

// Two threads: indexing a library runs for minutes in the background and must leave the machine to everything else.
const options = { dtype: "q8", session_options: { intraOpNumThreads: 2 } } as const;

function load(id: string, { Text, Vision }: (typeof FAMILIES)[keyof typeof FAMILIES]) {
  return Promise.all([AutoTokenizer.from_pretrained(id), Text.from_pretrained(id, options), AutoProcessor.from_pretrained(id), Vision.from_pretrained(id, options)]);
}
let ready: ReturnType<typeof load> | undefined;

function unit(embeddings: Tensor): Float32Array[] {
  const [count, dims] = embeddings.dims as [number, number];
  const data = embeddings.normalize(2, -1).data as Float32Array;
  return Array.from({ length: count }, (_, i) => data.slice(i * dims, (i + 1) * dims));
}

// One request at a time, so replies come back in request order.
let chain = Promise.resolve();
self.onmessage = ({ data: request }: MessageEvent<ImageRequest>) => {
  chain = chain.then(async () => {
    try {
      const family = FAMILIES[request.family];
      const [tokenizer, text, processor, vision] = await (ready ??= load(request.model, family));
      if ("texts" in request) {
        const out = await text(tokenizer(request.texts, { padding: family.padding, truncation: true }));
        return postMessage({ data: unit(out.text_embeds ?? out.pooler_output) });
      }
      const read = await Promise.all(request.images.map((path) => RawImage.read(path).catch(() => undefined)));
      const readable = read.filter((image) => image !== undefined);
      const out = readable.length ? await vision(await processor(readable)) : undefined;
      const vecs = out ? unit(out.image_embeds ?? out.pooler_output) : [];
      postMessage({ data: read.map((image) => image && vecs.shift()) });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
