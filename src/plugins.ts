import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "./contracts";
import { paths } from "./paths";

/** Plugin ids arrive from MCP tools, so this is the path-traversal guard. */
export function pluginFile(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Invalid plugin id: ${id}`);
  return join(paths.plugins, `${id}.ts`);
}

export async function loadPlugin(id: string): Promise<Plugin> {
  const file = pluginFile(id);
  // A new query string per file version makes Bun import the edited file instead of its cached module.
  const version = Bun.hash(await Bun.file(file).text());
  const mod = await import(`${file}?v=${version}`);
  if (!mod.default) throw new Error(`${file} has no default export`);
  return mod.default;
}

export async function loadPlugins(): Promise<Plugin[]> {
  const files = (await readdir(paths.plugins)).filter((f) => f.endsWith(".ts"));
  // A plugin that fails to load (say, mid-repair) is left out rather than taking the others down.
  const loaded = await Promise.all(
    files.map((f) => loadPlugin(f.slice(0, -3)).catch((err) => void console.error(`plugin ${f} failed to load`, err))),
  );
  return loaded.filter((p) => p !== undefined);
}
