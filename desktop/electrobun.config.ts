import type { ElectrobunConfig } from "electrobun";
import { join } from "node:path";

export default {
  app: {
    name: "bookmarkest",
    identifier: "dev.bookmarkest.desktop",
    version: "0.0.1",
  },
  build: {
    mainProcess: "bun",
    // the bundled main runs from inside the .app, so the repo path is fixed at build time
    bun: { entrypoint: "src/index.ts", define: { REPO_ROOT: JSON.stringify(join(import.meta.dir, "..")) } },
    mac: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
