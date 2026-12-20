import type { ElectrobunConfig } from "electrobun";

const sign = process.env.BOOKMARKIO_SIGN === "1" || Boolean(process.env.ELECTROBUN_DEVELOPER_ID);
const notarize = process.env.BOOKMARKIO_NOTARIZE === "1" || Boolean(process.env.ELECTROBUN_APPLEID || process.env.ELECTROBUN_APPLEAPIKEY);

export default {
  app: {
    name: "Bookmarkio",
    identifier: "app.bookmarkio.desktop",
    version: "0.1.0",
  },
  release: {
    baseUrl: process.env.BOOKMARKIO_RELEASE_BASE_URL || "https://github.com/SethBurkart123/bookmarkio/releases/latest/download",
    generatePatch: true,
  },
  build: {
    mainProcess: "bun",
    artifactFolder: "artifacts/chromium",
    bun: { entrypoint: "src/index.ts" },
    // Staged by `bun run stage`: the server's source, UI, plugins, bundled yt-dlp, and production node_modules,
    // less what it never loads (other platforms' onnxruntime, onnxruntime-web, a model cache).
    copy: { server: "server" },
    mac: {
      bundleCEF: true,
      defaultRenderer: "cef",
      icons: "../brand/final/icon-composer/icon.aup3.icon",
      codesign: sign,
      notarize: sign && notarize,
    },
  },
  runtime: { exitOnLastWindowClosed: false },
} satisfies ElectrobunConfig;
