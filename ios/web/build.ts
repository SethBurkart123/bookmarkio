// Builds the pages and posts the iOS app shows in its web views, from the desktop's own React code.
// bun ios/web/build.ts [out] — Xcode's build phase passes the app bundle's Web folder; the default is ios/build/web.
import tailwind from "bun-plugin-tailwind";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
process.chdir(root);
const out = resolve(process.argv[2] ?? "ios/build/web");
rmSync(out, { recursive: true, force: true });
const build = await Bun.build({
  entrypoints: ["ios/web/index.html"],
  outdir: out,
  target: "browser",
  minify: process.env.NODE_ENV !== "development",
  sourcemap: process.env.NODE_ENV === "development" ? "inline" : "none",
  publicPath: "./",
  plugins: [tailwind],
  define: { "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV === "development" ? "development" : "production") },
});
if (!build.success) throw new AggregateError(build.logs, "Could not build the iOS web views");
console.log(`iOS web views: ${build.outputs.length} files in ${out}`);
