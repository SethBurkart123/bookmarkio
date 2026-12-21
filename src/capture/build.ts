import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { paths } from "../paths";

/** A bundle this big means the plugin pulled in code it does not need in the browser. */
const MAX_BUNDLE = 1024 * 1024;

const TYPES = resolve(import.meta.dir, "types.ts");
const SDK = resolve(import.meta.dir, "../sdk.ts");
const dir = join(paths.captures, "bundles");

const cache = new Map<string, Promise<string>>();

/**
 * Bun cannot tell definePlugin({ sync, render, ... }) has no side effects, so without help tree shaking keeps the call and
 * every helper sync() uses lands in the browser. Marking define*Plugin( calls pure lets the default export drop out.
 */
export const markPure = (source: string) => source.replace(/(?<![\w.$])(define\w*Plugin)\s*(<[^()]*?>)?\s*\(/g, "/* @__PURE__ */ $1$2(");

const SERVER_ONLY = /^(node:|bun$|bun:|playwright-core$|camoufox-js$|@huggingface\/transformers$|linkedom$|unpdf$|@mozilla\/readability$|turndown$)/;

/** Names each file imports from server-only modules, so their browser stand-ins can export exactly those. */
function serverImports(source: string, into: Map<string, Set<string>>) {
  for (const m of source.matchAll(/(?:import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+["']([^"']+)["']/g)) {
    const [, clause = "", spec = ""] = m;
    if (!SERVER_ONLY.test(spec)) continue;
    const names = into.get(spec) ?? new Set<string>();
    into.set(spec, names);
    for (const part of clause.match(/\{([^}]*)\}/)?.[1]?.split(",") ?? []) {
      const name = part.replace(/^\s*type\s+/, "").split(/\s+as\s+/)[0]?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name) && name !== "default") names.add(name);
    }
  }
}

function browserSafe(): BunPlugin {
  const imported = new Map<string, Set<string>>();
  return {
    name: "bookmarkio-capture",
    setup(build) {
      build.onResolve({ filter: /^bookmarkio\/capture$/ }, () => ({ path: TYPES }));
      build.onResolve({ filter: /^bookmarkio$/ }, () => ({ path: SDK }));
      // The browser has no node: modules or server packages; capture code must not use them, and the helpers that do are shaken out.
      // Each importer needs its own stub. Another file may request different exports after the first stub is built.
      build.onResolve({ filter: SERVER_ONLY }, (args) => ({ path: args.path + "|" + args.importer, namespace: "unavailable" }));
      // Inert rather than throwing: a shared helper's module-level setup (outbound's BlockList) must not stop the bundle loading.
      build.onLoad({ filter: /.*/, namespace: "unavailable" }, (args) => {
        const names = [...(imported.get(args.path.split("|")[0]!) ?? [])];
        return {
          contents: [
            "const inert = new Proxy(function () {}, { get: (_, key) => key === Symbol.toPrimitive ? () => '' : inert, apply: () => inert, construct: () => inert });",
            "export default inert;",
            ...names.map((n) => `export const ${n} = inert;`),
          ].join("\n"),
          loader: "js",
        };
      });
      build.onLoad({ filter: /\.tsx?$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        serverImports(source, imported);
        return { contents: markPure(source), loader: args.path.endsWith("x") ? "tsx" : "ts" };
      });
    },
  };
}

/** The plugin file's capture export as one browser script that hands it to the extension's runtime. Cached by the file's contents. */
export function buildCapture(file: string, hash: string): Promise<string> {
  const key = `${file}:${hash}`;
  let built = cache.get(key);
  if (!built) {
    built = build(file, hash);
    cache.set(key, built);
    built.catch(() => cache.delete(key));
  }
  return built;
}

async function build(file: string, hash: string) {
  mkdirSync(dir, { recursive: true });
  // One entry per plugin file and version, deleted once built.
  const entry = join(dir, `entry-${Bun.hash(file)}-${hash}.ts`);
  await Bun.write(entry, `import { capture } from ${JSON.stringify(resolve(file))};\n(globalThis as any).__bookmarkioCapture.start(capture);\n`);
  const result = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife", minify: true, plugins: [browserSafe()], throw: false })
    .finally(() => rmSync(entry, { force: true }));
  if (!result.success) throw new Error(result.logs.map((l) => String(l.message ?? l)).join("\n") || "build failed");
  const code = await result.outputs[0]!.text();
  if (code.length > MAX_BUNDLE) throw new Error(`capture bundle is ${(code.length / 1024).toFixed(0)} KB, over the ${MAX_BUNDLE / 1024} KB limit`);
  return code;
}
