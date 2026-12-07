import { AutoConfig, AutoModel, mean_pooling, type DataType, type ProgressCallback, type Tensor } from "@huggingface/transformers";

/**
 * How a semantic model embeds, resolved when it is added. media: images and video windows too (EmbeddingGemma 2 only).
 * cpu: skips WebGPU, for a model built in the background: two WebGPU sessions at once crash Metal.
 */
export type Spec = { id: string; dtype: DataType; pooling: "mean" | "cls"; media: boolean; cpu?: true };

export const DEFAULT_SPEC: Spec = { id: "onnx-community/embeddinggemma-2-ONNX", dtype: "q4", pooling: "mean", media: true };

export function createEmbedder(spec: Spec, progress_callback?: ProgressCallback) {
  let device: "webgpu" | "cpu" = spec.cpu ? "cpu" : "webgpu";
  let model: Awaited<ReturnType<typeof AutoModel.from_pretrained>> | undefined;
  let first = true;
  return async (inputs: Record<string, Tensor>) => {
    for (;;) {
      try {
        if (!model) {
          const config = await AutoConfig.from_pretrained(spec.id, { progress_callback });
          Object.assign(config, { audio_config: null });
          model = await AutoModel.from_pretrained(spec.id, { config, device, dtype: spec.dtype, progress_callback, session_options: { intraOpNumThreads: 2 } });
        }
        const out = await model(inputs);
        // Sentence-transformers exports pool in the graph; plain encoders pool here, as their 1_Pooling config says.
        const pooled: Tensor | undefined = out.sentence_embedding ??
          (out.last_hidden_state && (spec.pooling === "cls" ? out.last_hidden_state.slice(null, 0) : mean_pooling(out.last_hidden_state, inputs.attention_mask!)).normalize(2, -1));
        if (!pooled) throw new Error(`${spec.id} does not output embeddings`);
        const vector = pooled.data as Float32Array;
        const selected = first ? device : undefined;
        first = false;
        return { vector, device: selected };
      } catch (error) {
        if (!first || device === "cpu") throw error;
        device = "cpu";
        await model?.dispose().catch(() => {}); // a failed GPU session can also fail to release
        model = undefined;
      }
    }
  };
}
