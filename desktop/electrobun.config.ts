import type { ElectrobunConfig } from "electrobun";

export default {
  app: {
    name: "bookmarkest",
    identifier: "dev.bookmarkest.desktop",
    version: "0.0.1",
  },
  build: {
    mainProcess: "bun",
    artifactFolder: "artifacts/chromium",
    bun: { entrypoint: "src/index.ts" },
    // Staged by `bun run stage`: the server's source, UI, plugins and production node_modules, less what it never loads
    // (other platforms' onnxruntime, onnxruntime-web which transformers inlines, a model cache Bun's package cache may carry).
    copy: { server: "server" },
    mac: { bundleCEF: true, defaultRenderer: "cef", icons: "../brand/final/icon-composer/icon.aup3.icon" },
  },
  runtime: { exitOnLastWindowClosed: false },
} satisfies ElectrobunConfig;
