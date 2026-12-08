import { homedir } from "node:os";
import { join } from "node:path";
import "./onnx-env";
import { env } from "@huggingface/transformers";

// The app bundle is replaced on upgrade. All model workers share this persistent cache.
env.cacheDir = process.env.BOOKMARKEST_CACHE ?? join(homedir(), "Library/Caches/bookmarkest");

export * from "@huggingface/transformers";
