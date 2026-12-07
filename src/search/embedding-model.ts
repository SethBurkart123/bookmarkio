import { AutoConfig, AutoModel, type Tensor } from "@huggingface/transformers";

export const id = "onnx-community/embeddinggemma-2-ONNX";

export function createEmbedder() {
  let device: "webgpu" | "cpu" = "webgpu";
  let model: Awaited<ReturnType<typeof AutoModel.from_pretrained>> | undefined;
  let first = true;
  return async (inputs: Record<string, Tensor>) => {
    for (;;) {
      try {
        if (!model) {
          const config = await AutoConfig.from_pretrained(id);
          Object.assign(config, { audio_config: null });
          model = await AutoModel.from_pretrained(id, { config, device, dtype: "q4", session_options: { intraOpNumThreads: 2 } });
        }
        const vector: Float32Array = (await model(inputs)).sentence_embedding.data;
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
