import { mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { plugin } from "bun";
import * as contracts from "./contracts";
import type { Plugin } from "./contracts";
import { fetchPublic } from "./outbound";
import { paths } from "./paths";
import { store } from "./store";

// A plugin in any folder imports the contract as "bookmarkest"; the same module instance the app uses, so `instanceof Html` holds.
plugin({
  name: "bookmarkest",
  setup(build) {
    build.module("bookmarkest", () => ({ exports: { ...contracts, fetchPublic }, loader: "object" }));
  },
});

mkdirSync(paths.personal, { recursive: true });

export const PLUGIN_ID = /^[a-z0-9-]+$/;

/** Where plugins load from, first wins: the folders and files the user added in their order, the personal folder, the bundled one. */
export const locations = () => [...store.setting<string[]>("locations", []), paths.personal, paths.plugins];

const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** A location's plugin files by id: a single .ts file, or the .ts files of a folder (of its plugins/ folder when it has one, as a repo does). */
export function filesIn(location: string): Map<string, string> {
  if (location.endsWith(".ts")) return new Map(statSync(location, { throwIfNoEntry: false }) ? [[basename(location, ".ts"), location]] : []);
  const dir = isDir(join(location, "plugins")) ? join(location, "plugins") : location;
  const files = isDir(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ts")) : [];
  return new Map(files.map((f) => [f.slice(0, -3), join(dir, f)] as const).filter(([id]) => PLUGIN_ID.test(id)));
}

/** Every plugin id with the file it loads from. */
export function activeFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const location of locations()) for (const [id, file] of filesIn(location)) if (!files.has(id)) files.set(id, file);
  return files;
}

/** The file a plugin loads from; a new id's file goes in the personal folder. Plugin ids arrive from MCP tools, so this is the path-traversal guard. */
export function pluginFile(id: string): string {
  if (!PLUGIN_ID.test(id)) throw new Error(`Invalid plugin id: ${id}`);
  return activeFiles().get(id) ?? join(paths.personal, `${id}.ts`);
}

async function load(file: string): Promise<Plugin> {
  // A new query string per file version makes Bun import the edited file instead of its cached module.
  const version = Bun.hash(await Bun.file(file).text());
  const mod = await import(`${file}?v=${version}`);
  if (!mod.default) throw new Error(`${file} has no default export`);
  return mod.default;
}

export const loadPlugin = (id: string) => load(pluginFile(id));

export async function loadPlugins(): Promise<Plugin[]> {
  // A plugin that fails to load (say, mid-repair) is left out rather than taking the others down.
  const loaded = await Promise.all([...activeFiles().values()].map((f) => load(f).catch((err) => void console.error(`plugin ${f} failed to load`, err))));
  return loaded.filter((p) => p !== undefined);
}
