import { mkdirSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { plugin } from "bun";
import type { Plugin, Reranker, SearchEngine, SettingField, Settings } from "./contracts";
import { paths } from "./paths";
import * as sdk from "./sdk";
import * as captureApi from "./capture/types";
import { emit, store, subscribe } from "./store";

// Plugins in any folder import the SDK as "bookmarkio",
// sharing the exact module instance the app uses so `instanceof Html` and `instanceof NeedsAuth` always hold.
plugin({
  name: "bookmarkio",
  setup(build) {
    const exports = { ...sdk };
    build.module("bookmarkio", () => ({ exports, loader: "object" }));
    build.module("bookmarkio/capture", () => ({ exports: { ...captureApi }, loader: "object" }));
  },
});

mkdirSync(paths.personal, { recursive: true });
mkdirSync(paths.otaPlugins, { recursive: true });

export const PLUGIN_ID = /^[a-z0-9-]+$/;

/** Where plugins load from, first wins: the folders and files the user added in their order, the personal folder, live OTA updates, the bundled one. */
export const locations = () => [...store.setting<string[]>("locations", []), paths.personal, paths.otaPlugins, paths.plugins];

const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const pluginDir = (location: string) => isDir(join(location, "plugins")) ? join(location, "plugins") : location;

type Loaded = { default?: Plugin<any>; engine?: SearchEngine; reranker?: Reranker; capture?: captureApi.CaptureSpec<any> };

const fileCache = new Map<string, { stamp: string; hash: bigint; loaded: Loaded }>();

export function clearPluginCache(file?: string) {
  if (file) fileCache.delete(file);
  else fileCache.clear();
}

/** Directory watches survive editors replacing individual files by rename. */
export function watchPlugins() {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout>;
  const notify = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      clearPluginCache();
      emit({ type: "plugins" });
    }, 100);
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
  const unsubscribe = subscribe((event) => { if (event.type === "plugins") { clearPluginCache(); refresh(); } });
  return () => { unsubscribe(); clearTimeout(timer); for (const watcher of watchers.values()) watcher.close(); };
}

/** A location's plugin files by id: a single .ts file, or the .ts files of a folder (of its plugins/ folder when it has one, as a repo does). */
export function filesIn(location: string): Map<string, string> {
  if (location.endsWith(".ts")) return new Map(statSync(location, { throwIfNoEntry: false }) ? [[basename(location, ".ts"), location]] : []);
  const dir = pluginDir(location);
  const files = isDir(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ts")).sort() : [];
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

const reserved = new Set(["text", "images", "keyword", "semantic", "cross-encoder"]);

function validField(f: SettingField): boolean {
  if (!f || typeof f.key !== "string" || typeof f.label !== "string") return false;
  switch (f.type) {
    case "select":
      return Array.isArray(f.options) &&
        f.options.every((o) => typeof o?.value === "string" && typeof o.label === "string") &&
        f.options.some((o) => o.value === f.default);
    case "boolean":
      return typeof f.default === "boolean";
    case "number":
      return typeof f.default === "number" && Number.isFinite(f.default);
    case "text":
      return typeof f.default === "string";
    default:
      return false;
  }
}

export async function loadFile(file: string): Promise<Loaded> {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  const stamp = stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
  const cached = stamp ? fileCache.get(file) : undefined;
  if (cached && cached.stamp === stamp) return cached.loaded;

  const version = Bun.hash(await Bun.file(file).text());
  if (cached && cached.hash === version) {
    cached.stamp = stamp;
    return cached.loaded;
  }

  // A new query string per file version makes Bun import the edited file instead of its cached module.
  const mod: Loaded = await import(`${file}?v=${version}`);
  if (!mod.default && !mod.engine && !mod.reranker) throw new Error(`${file} exports no platform (default), engine or reranker`);
  const fileId = basename(file, ".ts");
  for (const entry of [mod.default, mod.engine, mod.reranker]) {
    if (entry === undefined) continue;
    if (!entry || typeof entry.id !== "string" || !PLUGIN_ID.test(entry.id) || typeof entry.name !== "string")
      throw new Error("Invalid plugin id or name");
    if (entry.settings !== undefined && (!Array.isArray(entry.settings) || !entry.settings.every(validField)))
      throw new Error(`Invalid settings for ${entry.id}`);
  }
  if (mod.default && PLUGIN_ID.test(fileId) && mod.default.id !== fileId)
    throw new Error(`Plugin id "${mod.default.id}" must match filename "${fileId}.ts"`);
  if (mod.engine && [mod.engine.index, mod.engine.remove, mod.engine.query].some((fn) => typeof fn !== "function"))
    throw new Error("Invalid search engine");
  if (mod.reranker && typeof mod.reranker.rerank !== "function") throw new Error("Invalid reranker");
  if (mod.default && reserved.has(mod.default.id)) throw new Error(`Reserved plugin id: ${mod.default.id}`);
  if (mod.capture !== undefined) {
    if (!mod.default) throw new Error(`${file} exports capture but no platform (default)`);
    captureApi.validateCapture(mod.capture, mod.default.id);
  }

  if (stamp) fileCache.set(file, { stamp, hash: BigInt(version), loaded: mod });
  return mod;
}

export async function loadPlugin(id: string): Promise<Plugin<any>> {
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

/** Every plugin with a browser capture export, with the file it builds from and that file's content hash. */
export async function capturePlugins(): Promise<{ plugin: Plugin<any>; capture: captureApi.CaptureSpec<any>; file: string; hash: string }[]> {
  const out = [];
  for (const [, file] of activeFiles()) {
    const mod = await loadFile(file).catch(() => undefined);
    if (!mod?.default || !mod.capture) continue;
    out.push({ plugin: mod.default, capture: mod.capture, file, hash: String(fileCache.get(file)?.hash ?? Bun.hash(await Bun.file(file).text())) });
  }
  return out;
}

export const loadPlugins = async (): Promise<Plugin<any>[]> => (await loadAll()).flatMap((m) => m.default ?? []);

export async function loadSearchPlugins(): Promise<{ engines: SearchEngine[]; rerankers: Reranker[] }> {
  const loaded = await loadAll();
  const ids = new Set([...reserved, ...loaded.flatMap((m) => m.default?.id ?? [])]);
  function available(entry: SearchEngine | Reranker) {
    if (ids.has(entry.id)) {
      console.error(`Duplicate plugin id: ${entry.id}`);
      return false;
    }
    ids.add(entry.id);
    return true;
  }
  return { engines: loaded.flatMap((m) => m.engine ?? []).filter(available), rerankers: loaded.flatMap((m) => m.reranker ?? []).filter(available) };
}

type HasSettings = { id: string; settings?: SettingField[] };
const stored = (thing: HasSettings) => store.setting<Settings>(`settings:${thing.id}`, {});

function validValue(field: SettingField, value: unknown): boolean {
  switch (field.type) {
    case "select":
      return typeof value === "string" && field.options.some((o) => o.value === value);
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value) &&
        (field.min === undefined || value >= field.min) &&
        (field.max === undefined || value <= field.max);
    case "text":
      return typeof value === "string";
  }
}

/** A platform's, engine's or reranker's current values: its declared defaults with the stored ones over them. */
export function settingsOf(thing: HasSettings): Settings {
  const values = stored(thing);
  return Object.fromEntries(
    (thing.settings ?? []).map((f) => [f.key, validValue(f, values[f.key]) ? values[f.key]! : f.default]),
  );
}

/** Stores the given values, leaving the other keys as they are, and returns every value. Throws on a key or value the declaration does not allow. */
export function saveSettings(thing: HasSettings, values: Settings): Settings {
  for (const [key, value] of Object.entries(values)) {
    const field = thing.settings?.find((f) => f.key === key);
    if (!field) throw new Error(`${thing.id} has no setting "${key}"`);
    if (!validValue(field, value)) {
      if (field.type === "select")
        throw new Error(`${key} must be one of: ${field.options.map((o) => o.value).join(", ")}`);
      throw new Error(`Invalid value for ${key} (expected ${field.type})`);
    }
  }
  store.setSetting(`settings:${thing.id}`, { ...stored(thing), ...values });
  return settingsOf(thing);
}
