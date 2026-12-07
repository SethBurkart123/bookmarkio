import "./cache";
import { AutoConfig, AutoModel, EmbeddingGemma2Processor, RawImage, RawVideo } from "@huggingface/transformers";

const id = "onnx-community/embeddinggemma-2-ONNX";
export type Request = { text: string } | { image: string } | { video: string; at: number; seconds: number };

async function load() {
  const config = await AutoConfig.from_pretrained(id);
  Object.assign(config, { audio_config: null });
  const model = await AutoModel.from_pretrained(id, { config, device: "cpu", dtype: "q4", session_options: { intraOpNumThreads: 2 } });
  const processor = await EmbeddingGemma2Processor.from_pretrained(id) as EmbeddingGemma2Processor;
  // The smallest supported vision budget keeps a background window short enough for interactive queries.
  Object.assign(processor.image_processor!, { max_soft_tokens: 70 });
  processor.video_processor.frame_processor.max_soft_tokens = 70;
  return { model, processor };
}
let ready: ReturnType<typeof load> | undefined;

// Read one local window at 1 fps. Fixed-size RGB frames bound memory independently of the source resolution.
async function videoWindow(file: string, at: number, seconds: number) {
  const side = 224;
  const size = side * side * 3;
  const proc = Bun.spawn(["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-ss", String(at), "-i", file,
    "-t", String(seconds), "-an", "-vf", `fps=1:round=up,scale=${side}:${side}:force_original_aspect_ratio=decrease,pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2`,
    "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { stdout: "pipe", stderr: "ignore" });
  const data = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  if (await proc.exited) return;
  const frames = [];
  for (let i = 0; i + size <= data.length; i += size) frames.push(new RawImage(data.subarray(i, i + size), side, side, 3));
  return frames.length ? new RawVideo(frames, frames.length) : undefined;
}

let chain = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
  chain = chain.then(async () => {
    try {
      const { model, processor } = await (ready ??= load().catch(e => { ready = undefined; throw e; }));
      let inputs;
      if ("text" in data) inputs = processor.tokenizer!(data.text.replaceAll("<|", "< |"), { truncation: true, max_length: 512 });
      else if ("image" in data) {
        const image = await RawImage.read(data.image).catch(() => undefined);
        if (!image) return void postMessage({ data: null });
        inputs = await processor(null, image);
      } else {
        const video = await videoWindow(data.video, data.at, data.seconds);
        if (!video) return void postMessage({ data: null });
        inputs = await processor(null, undefined, undefined, video);
      }
      postMessage({ data: (await model(inputs)).sentence_embedding.data });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
