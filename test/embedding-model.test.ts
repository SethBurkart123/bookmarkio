import { expect, spyOn, test } from "bun:test";
import "../src/search/cache";
import { AutoModel, AutoTokenizer } from "@huggingface/transformers";
import { createEmbedder, DEFAULT_SPEC } from "../src/search/embedding-model";

test.each(["initialisation", "first inference"])("CPU embeds the same batch after WebGPU fails at %s", async (failure) => {
  const tokenizer = await AutoTokenizer.from_pretrained(DEFAULT_SPEC.id);
  const inputs = tokenizer(["a red apple", "a blue bird"], { padding: true });
  const load = AutoModel.from_pretrained.bind(AutoModel);
  const devices: unknown[] = [];
  const spy = spyOn(AutoModel, "from_pretrained").mockImplementation(async (name, options) => {
    devices.push(options?.device);
    if (options?.device !== "webgpu") return load(name, options);
    if (failure === "initialisation") throw new Error("no adapter");
    return Object.assign(async () => { throw new Error("GPU inference failed"); }, { async dispose() {} }) as any;
  });
  try {
    const embed = createEmbedder(DEFAULT_SPEC);
    const first = await embed(inputs);
    expect(first.device).toBe("cpu");
    expect(first.vector).toHaveLength(2 * 768);
    const next = await embed(inputs);
    expect(next.device).toBeUndefined();
    expect(next.vector).toEqual(first.vector);
    expect(devices).toEqual(["webgpu", "cpu"]);
  } finally {
    spy.mockRestore();
  }
}, 60_000);
