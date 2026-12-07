import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outbound } from "../src/outbound";

// Preloaded by bunfig.toml, so paths.ts sees these before any test imports it.
process.env.BOOKMARKEST_HOME = mkdtempSync(join(tmpdir(), "bookmarkest-home-"));
process.env.BOOKMARKEST_PLUGINS = mkdtempSync(join(tmpdir(), "bookmarkest-plugins-"));

// Fixtures run on localhost; tests of the outbound policy turn this off.
outbound.allowPrivate = true;
