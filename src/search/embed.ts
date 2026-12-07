import "./cache";
import { AutoTokenizer, EmbeddingGemma2Processor, RawImage, RawVideo, type ProgressInfo } from "@huggingface/transformers";
import { createEmbedder, type Spec } from "./embedding-model";

/** A worker serves one model; a text-only model answers image and video requests with null. */
export type Request = { model: Spec } & ({ texts: string[] } | { image: string } | { video: string; start: number; seconds: number });

// Bytes of every file being downloaded, posted as { progress } beside the replies.
const files = new Map<string, [loaded: number, total: number]>();
function progress(p: ProgressInfo) {
  if (p.status !== "progress") return;
  files.set(p.file, [p.loaded, p.total]);
  const sum = (i: 0 | 1) => files.values().reduce((n, f) => n + f[i], 0);
  postMessage({ progress: { loaded: sum(0), total: sum(1) } });
}

async function load(spec: Spec) {
  const options = { progress_callback: progress };
  if (!spec.media) return { tokenizer: await AutoTokenizer.from_pretrained(spec.id, options), embed: createEmbedder(spec, progress) };
  const processor = await EmbeddingGemma2Processor.from_pretrained(spec.id, options) as EmbeddingGemma2Processor;
  // The smallest supported vision budget keeps a background window short enough for interactive queries.
  Object.assign(processor.image_processor!, { max_soft_tokens: 70 });
  processor.video_processor.frame_processor.max_soft_tokens = 70;
  return { processor, tokenizer: processor.tokenizer!, embed: createEmbedder(spec, progress) };
}
let ready: ReturnType<typeof load> | undefined;

// Read one local window at 1 fps. Fixed-size RGB frames bound memory independently of the source resolution.
async function videoWindow(file: string, start: number, seconds: number) {
  const side = 224;
  const size = side * side * 3;
  const proc = Bun.spawn(["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-ss", String(start), "-i", file,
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
      const { processor, tokenizer, embed } = await (ready ??= load(data.model).catch(e => { ready = undefined; throw e; }));
      let inputs;
      if ("texts" in data) inputs = tokenizer(data.texts.map(t => t.replaceAll("<|", "< |")), { padding: true, truncation: true, max_length: 512 });
      else if (!processor) return void postMessage({ data: null });
      else if ("image" in data) {
        const image = await RawImage.read(data.image).catch(() => undefined);
        if (!image) return void postMessage({ data: null });
        inputs = await processor(null, image);
      } else {
        const video = await videoWindow(data.video, data.start, data.seconds);
        if (!video) return void postMessage({ data: null });
        inputs = await processor(null, undefined, undefined, video);
      }
      postMessage({ data: await embed(inputs) });
    } catch (e) {
      postMessage({ error: String(e) });
    }
  });
};
