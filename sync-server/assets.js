// Bun embeds these assets when the standalone server is compiled.
import bundle from "./web/ui.tar.gz" with { type: "file" };
import worker from "./web/sw.js" with { type: "file" };
import manifest from "./web/manifest.webmanifest" with { type: "file" };
import icon192 from "./web/icon-192.png" with { type: "file" };
import icon512 from "./web/icon-512.png" with { type: "file" };

import showcaseStyle from "./web/showcase.css" with { type: "file" };
import showcaseScript from "./web/showcase.js" with { type: "file" };

export const shell = await new Bun.Archive(await Bun.file(bundle).arrayBuffer()).files();

export const assets = {
  "/showcase.css": [showcaseStyle, "text/css"], "/showcase.js": [showcaseScript, "text/javascript"],
  "/sw.js": [worker, "text/javascript"],
  "/manifest.webmanifest": [manifest, "application/manifest+json"], "/icon-192.png": [icon192, "image/png"], "/icon-512.png": [icon512, "image/png"],
};
