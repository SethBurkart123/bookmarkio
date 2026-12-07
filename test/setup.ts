import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Preloaded by bunfig.toml, so paths.ts sees these before any test imports it.
process.env.BOOKMARKEST_HOME = mkdtempSync(join(tmpdir(), "bookmarkest-home-"));
process.env.BOOKMARKEST_PLUGINS = mkdtempSync(join(tmpdir(), "bookmarkest-plugins-"));
