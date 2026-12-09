import { mkdirSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { plugin } from "bun";
import { articleContent, renderArticle } from "../plugins/shared/article";
import { thread, threadCss } from "../plugins/shared/thread";
import * as contracts from "./contracts";
import type { Plugin, Reranker, SearchEngine, SettingField, Settings } from "./contracts";
import { fetchPublic } from "./outbound";
import { paths } from "./paths";
import { emit, store, subscribe } from "./store";

// A plugin in any folder imports the contract as "bookmarkest"; the same module instance the app uses, so `instanceof Html` holds.
plugin({
  name: "bookmarkest",
  setup(build) {
    build.module("bookmarkest", () => ({ exports: { ...contracts, fetchPublic, thread, threadCss, articleContent, renderArticle }, loader: "object" }));
  },
});

mkdirSync(paths.personal, { recursive: true });

export const PLUGIN_ID = /^[a-z0-9-]+$/;

/** Where plugins load from, first wins: the folders and files the user added in their order, the personal folder, the bundled one. */
export const locations = () => [...store.setting<string[]>("locations", []), paths.personal, paths.plugins];

const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const pluginDir = (location: string) => isDir(join(location, "plugins")) ? join(location, "plugins") : location;

/** Directory watches survive editors replacing individual files by rename. */
export function watchPlugins() {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout>;
  const notify = () => {
    clearTimeout(timer);
    timer = setTimeout(() => emit({ type: "plugins" }), 100);
  };
  function refresh() {
    const configured = new Set(locations());
    for (const [location, watcher] of watchers) {
      if (!configured.has(location)) { watcher.close(); watchers.delete(location); }
    }
    for (const location of configured) {
      if (watchers.has(location)) continue;
      try {
        const file = location.endsWith(".ts") ? basename(location) : undefined;
        const dir = file ? dirname(location) : pluginDir(location);
        const watcher = watch(dir, { persistent: false }, (_, name) => {
          if (!name || (file ? name === file : /^[a-z0-9-]+\.ts$/.test(name) || name === basename(dir))) notify();
        });
        watchers.set(location, watcher);
        watcher.on("error", () => { watchers.delete(location); watcher.close(); notify(); });
      } catch { /* An offline or removed source can be retried on the next source change. */ }
    }
  }
  refresh();
  const unsubscribe = subscribe((event) => { if (event.type === "plugins") refresh(); });
  return () => { unsubscribe(); clearTimeout(timer); for (const watcher of watchers.values()) watcher.close(); };
}

/** A location's plugin files by id: a single .ts file, or the .ts files of a folder (of its plugins/ folder when it has one, as a repo does). */
export function filesIn(location: string): Map<string, string> {
  if (location.endsWith(".ts")) return new Map(statSync(location, { throwIfNoEntry: false }) ? [[basename(location, ".ts"), location]] : []);
  const dir = pluginDir(location);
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

/** A plugin file's exports: a platform by default, a search engine and a reranker by name; at least one. */
type Loaded = { default?: Plugin; engine?: SearchEngine; reranker?: Reranker };

const reserved = new Set(["text", "images", "keyword", "semantic", "cross-encoder"]);

export async function loadFile(file: string): Promise<Loaded> {
  // A new query string per file version makes Bun import the edited file instead of its cached module.
  const version = Bun.hash(await Bun.file(file).text());
  const mod: Loaded = await import(`${file}?v=${version}`);
  if (!mod.default && !mod.engine && !mod.reranker) throw new Error(`${file} exports no platform (default), engine or reranker`);
  for (const entry of [mod.default, mod.engine, mod.reranker]) {
    if (entry === undefined) continue;
    if (!entry || typeof entry.id !== "string" || !PLUGIN_ID.test(entry.id) || typeof entry.name !== "string")
      throw new Error("Invalid plugin id or name");
    if (entry.settings !== undefined && (!Array.isArray(entry.settings) || !entry.settings.every(f =>
      f?.type === "select" && typeof f.key === "string" && typeof f.label === "string" && Array.isArray(f.options) &&
      f.options.every(o => typeof o?.value === "string" && typeof o.label === "string") && f.options.some(o => o.value === f.default))))
      throw new Error(`Invalid settings for ${entry.id}`);
  }
  if (mod.engine && [mod.engine.index, mod.engine.remove, mod.engine.query].some(fn => typeof fn !== "function"))
    throw new Error("Invalid search engine");
  if (mod.reranker && typeof mod.reranker.rerank !== "function") throw new Error("Invalid reranker");
  if (mod.default && reserved.has(mod.default.id)) throw new Error(`Reserved plugin id: ${mod.default.id}`);
  return mod;
}

export async function loadPlugin(id: string): Promise<Plugin> {
  const file = pluginFile(id);
  const platform = (await loadFile(file)).default;
  if (!platform) throw new Error(`${file} has no platform: no default export`);
  return platform;
}

async function loadAll(): Promise<Loaded[]> {
  // A plugin that fails to load (say, mid-repair) is left out rather than taking the others down.
  const loaded = await Promise.all([...activeFiles().values()].map((f) => loadFile(f).catch((err) => void console.error(`plugin ${f} failed to load`, err))));
  return loaded.filter((m) => m !== undefined);
}

export const loadPlugins = async (): Promise<Plugin[]> => (await loadAll()).flatMap((m) => m.default ?? []);

export async function loadSearchPlugins(): Promise<{ engines: SearchEngine[]; rerankers: Reranker[] }> {
  const loaded = await loadAll();
  const ids = new Set([...reserved, ...loaded.flatMap(m => m.default?.id ?? [])]);
  function available(entry: SearchEngine | Reranker) {
    if (ids.has(entry.id)) {
      console.error(`Duplicate plugin id: ${entry.id}`);
      return false;
    }
    ids.add(entry.id);
    return true;
  }
  return { engines: loaded.flatMap(m => m.engine ?? []).filter(available), rerankers: loaded.flatMap(m => m.reranker ?? []).filter(available) };
}

type HasSettings = { id: string; settings?: SettingField[] };
const stored = (thing: HasSettings) => store.setting<Settings>(`settings:${thing.id}`, {});

/** A platform's, engine's or reranker's current values: its declared defaults with the stored ones over them. */
export function settingsOf(thing: HasSettings): Settings {
  const values = stored(thing);
  return Object.fromEntries((thing.settings ?? []).map((f) => [f.key, f.options.find(o => o.value === values[f.key])?.value ?? f.default]));
}

/** Stores the given values, leaving the other keys as they are, and returns every value. Throws on a key or value the declaration does not allow. */
export function saveSettings(thing: HasSettings, values: Settings): Settings {
  for (const [key, value] of Object.entries(values)) {
    const field = thing.settings?.find((f) => f.key === key);
    if (!field) throw new Error(`${thing.id} has no setting "${key}"`);
    if (!field.options.some(o => o.value === value))
      throw new Error(`${key} must be one of: ${field.options.map((o) => o.value).join(", ")}`);
  }
  store.setSetting(`settings:${thing.id}`, { ...stored(thing), ...values });
  return settingsOf(thing);
}
