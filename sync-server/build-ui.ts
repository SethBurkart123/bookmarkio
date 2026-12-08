// Build from the desktop's React entrypoint. The relay distribution includes the resulting archive.
import tailwind from "bun-plugin-tailwind";
import { basename, resolve } from "node:path";

process.chdir(resolve(import.meta.dir, ".."));
const build = await Bun.build({
  entrypoints: ["ui/index.html"], target: "browser", minify: true,
  publicPath: "/assets/", plugins: [tailwind], define: { "process.env.NODE_ENV": '"production"' },
});
if (!build.success) throw new AggregateError(build.logs, "Could not build Bookmarkio");
const plugins = [...new Bun.Glob("*.ts").scanSync("plugins")].filter(p => p !== "fuzzy.ts").sort();
const entry = [
  'import { Html } from "./src/contracts";',
  'import { webView } from "./src/server/plugin-html";',
  ...plugins.map((path,i) => `import p${i} from "./plugins/${path}";`),
  `const plugins = [${plugins.map((_,i)=>"p"+i)}];`,
  'export const catalog = plugins.map(({id,name,loginUrl,site}) => ({id,name,loginUrl,site,canFetch:false,canSync:false}));',
  'export const css = plugins.filter(p => p.css).map(p => "@scope ([data-plugin=" + JSON.stringify(p.id) + "]) {" + p.css.replace(/\\.plugin-body\\b/g, ":scope") + "}").join("\\n");',
  'export function render(bookmark, view) { const plugin = plugins.find(p => p.id === bookmark.plugin); if (!plugin) return; const value = plugin.render(bookmark, view); return String(value instanceof Html ? value : webView(value)); }',
].join("\n");
const renderer = await Bun.build({
  entrypoints:["hosted-render-entry"], target:"bun", minify:true,
  plugins:[{name:"hosted-renderers",setup(build) {
    build.onResolve({filter:/^hosted-render-entry$/},()=>({path:"entry.ts",namespace:"hosted"}));
    build.onLoad({filter:/.*/,namespace:"hosted"},()=>({contents:entry,loader:"ts",resolveDir:process.cwd()}));
    build.onResolve({filter:/^\./,namespace:"hosted"},args=>({path:resolve(process.cwd(),args.path.endsWith(".ts") ? args.path : args.path+".ts")}));
  }}],
});
if (!renderer.success) throw new AggregateError(renderer.logs,"Could not build hosted renderers");
const rendererPath = resolve("sync-server/renderers.js");
await Bun.write(rendererPath,renderer.outputs[0]!);
const files: Record<string, Blob> = {"plugins.css":new Blob([(await import(rendererPath)).css])};
for (const output of build.outputs) {
  const name = basename(output.path);
  files[name] = name === "index.html" ? new Blob([(await output.text()).replace("</head>", '<link rel="manifest" href="/manifest.webmanifest"></head>')]) : output;
}
await Bun.Archive.write("sync-server/web/ui.tar.gz", files, { compress: "gzip" });
