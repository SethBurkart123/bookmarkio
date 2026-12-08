// Bun embeds these assets when the standalone server is compiled.
import index from "./web/index.html" with { type: "file" };
import app from "./web/app.js" with { type: "file" };
import style from "./web/style.css" with { type: "file" };
import worker from "./web/sw.js" with { type: "file" };
import manifest from "./web/manifest.webmanifest" with { type: "file" };
import icon192 from "./web/icon-192.png" with { type: "file" };
import icon512 from "./web/icon-512.png" with { type: "file" };

import showcaseStyle from "./web/showcase.css" with { type: "file" };
import showcaseScript from "./web/showcase.js" with { type: "file" };

export const assets = {
  "/showcase.css": [showcaseStyle, "text/css"], "/showcase.js": [showcaseScript, "text/javascript"],
  "/": [index, "text/html; charset=utf-8"], "/save": [index, "text/html; charset=utf-8"],
  "/app.js": [app, "text/javascript"], "/style.css": [style, "text/css"], "/sw.js": [worker, "text/javascript"],
  "/manifest.webmanifest": [manifest, "application/manifest+json"], "/icon-192.png": [icon192, "image/png"], "/icon-512.png": [icon512, "image/png"],
};
