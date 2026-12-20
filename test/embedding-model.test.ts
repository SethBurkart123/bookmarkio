import { expect, spyOn, test } from "bun:test";
import { AutoConfig, AutoModel } from "../src/search/transformers";
import { createEmbedder, DEFAULT_SPEC } from "../src/search/embedding-model";

// The model is faked: what is checked is the fallback, not the embedding.
test.each(["initialisation", "first inference"])("CPU embeds the same batch after WebGPU fails at %s", async (failure) => {
  const devices: unknown[] = [];
  const config = spyOn(AutoConfig, "from_pretrained").mockResolvedValue({} as any);
  const model = spyOn(AutoModel, "from_pretrained").mockImplementation(async (_name, options) => {
    devices.push(options?.device);
    if (options?.device === "webgpu" && failure === "initialisation") throw new Error("no adapter");
    const run = options?.device === "webgpu"
      ? async () => { throw new Error("GPU inference failed"); }
      : async () => ({ sentence_embedding: { data: new Float32Array([0.6, 0.8]) } });
    return Object.assign(run, { async dispose() {} }) as any;
  });
  try {
    const embed = createEmbedder(DEFAULT_SPEC);
    expect(await embed({})).toEqual({ vector: new Float32Array([0.6, 0.8]), device: "cpu" });
    expect((await embed({})).device).toBeUndefined();
    expect(devices).toEqual(["webgpu", "cpu"]);
  } finally {
    config.mockRestore();
    model.mockRestore();
  }
});
