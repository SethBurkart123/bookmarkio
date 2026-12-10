// Build from the desktop's React entrypoint. The relay distribution includes the resulting archive.
import tailwind from "bun-plugin-tailwind";
import { basename, resolve } from "node:path";

process.chdir(resolve(import.meta.dir, ".."));
const build = await Bun.build({
  entrypoints: ["ui/index.html"], target: "browser", minify: true,
  publicPath: "/assets/", plugins: [tailwind], define: { "process.env.NODE_ENV": '"production"' },
});
if (!build.success) throw new AggregateError(build.logs, "Could not build Bookmarkio");
const plugins = [...new Bun.Glob("*.ts").scanSync("plugins")].filter((p) => p !== "fuzzy.ts").sort();
const entry = [
  'import { normalizeView } from "./src/contracts";',
  'import { renderViewToHtml } from "./src/server/view-html";',
  ...plugins.map((path, i) => `import p${i} from "./plugins/${path}";`),
  `const plugins = [${plugins.map((_, i) => "p" + i)}];`,
  'export const catalog = plugins.map(({ id, name, loginUrl, site }) => ({ id, name, loginUrl, site, canFetch: false, canSync: false }));',
  'export const css = plugins.filter((p) => p.css).map((p) => "@scope ([data-plugin=" + JSON.stringify(p.id) + "]) {" + p.css.replace(/\\.plugin-body\\b/g, ":scope") + "}").join("\\n");',
  'export function render(bookmark, viewMode) { const plugin = plugins.find((p) => p.id === bookmark.plugin); if (!plugin) return; const view = normalizeView(plugin.render(bookmark, viewMode)); return { view, html: String(renderViewToHtml(view, bookmark, viewMode)) }; }',
  'export function timestampUrl(pluginId, url, seconds) { const plugin = plugins.find((p) => p.id === pluginId); return plugin?.timestampUrl ? plugin.timestampUrl(new URL(url.href), seconds) : Object.assign(new URL(url.href), { hash: "t=" + seconds }); }',
].join("\n");
const renderer = await Bun.build({
  entrypoints: ["hosted-render-entry"], target: "bun", minify: true,
  plugins: [{
    name: "hosted-renderers",
    setup(build) {
      build.onResolve({ filter: /^hosted-render-entry$/ }, () => ({ path: "entry.ts", namespace: "hosted" }));
      build.onResolve({ filter: /^bookmark(?:io|est)$/ }, () => ({ path: resolve(process.cwd(), "src/sdk.ts") }));
      build.onLoad({ filter: /.*/, namespace: "hosted" }, () => ({ contents: entry, loader: "ts", resolveDir: process.cwd() }));
      build.onResolve({ filter: /^\./, namespace: "hosted" }, (args) => ({ path: resolve(process.cwd(), args.path.endsWith(".ts") ? args.path : args.path + ".ts") }));
    },
  }],
});
if (!renderer.success) throw new AggregateError(renderer.logs, "Could not build hosted renderers");
const rendererPath = resolve("sync-server/renderers.js");
await Bun.write(rendererPath, renderer.outputs[0]!);
const files: Record<string, Blob> = { "plugins.css": new Blob([(await import(rendererPath)).css]) };
for (const output of build.outputs) {
  const name = basename(output.path);
  files[name] = name === "index.html" ? new Blob([(await output.text()).replace("</head>", '<link rel="manifest" href="/manifest.webmanifest"></head>')]) : output;
}
await Bun.Archive.write("sync-server/web/ui.tar.gz", files, { compress: "gzip" });
