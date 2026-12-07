import { homedir } from "node:os";
import { join } from "node:path";
import { env } from "@huggingface/transformers";

// The app bundle is replaced on upgrade. All model workers share this persistent cache.
env.cacheDir = join(homedir(), "Library/Caches/bookmarkest");
