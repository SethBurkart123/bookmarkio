import type { Feed, Handoff, Item } from "../../src/contracts";
import { chromeVersion } from "./browsers";

/** Capture state shared by the background, the popup and the settings page. All of it lives in storage.local. */

/** One plugin the backend can capture, as GET /api/capture/scripts lists it. */
export interface CatalogPlugin {
  id: string;
  name: string;
  /** The platform's home page, which names its logo. */
  site?: string;
  hash: string;
  runtime: number;
  matches: string[];
  feeds: Feed[];
  backfill?: { feed: string; url: string; hint?: string }[];
}

export interface CaptureSettings {
  debug?: boolean;
  /** Stops sending without unregistering anything. */
  paused: boolean;
  /** Each of the backend's plugins the user has switched on or off; one never chosen is missing. */
  plugins: Record<string, { on: boolean }>;
}

export interface Who { handle: string; name?: string; avatar?: string }

export interface CaptureRecord {
  id: string;
  plugin: string;
  at: string;
  who?: Who;
  session?: string;
  kind: "save" | "unsave" | "identify" | "update";
  feed?: string;
  item?: Item;
  handoff?: Handoff;
  externalId?: string;
}

export type Connection = "ok" | "down" | "unpaired";
export type UserScripts = "on" | "off" | "unsupported";

export interface Status {
  server: string;
  connection: Connection;
  userScripts: UserScripts;
  capture: CaptureSettings;
  catalog: CatalogPlugin[];
  /** Plugins whose scripts are registered right now. */
  running: string[];
  /** Plugins switched on whose sites Chrome has not granted. */
  missingSites: string[];
  queued: number;
  /** When the capture scripts last changed; pages loaded before then run without them. */
  registeredAt?: number;
  sent: number;
  lastSentAt?: string;
  lastError?: string;
  setupDone: boolean;
  /** Bundles built for a newer runtime than this extension has. */
  needsUpdate: string[];
}

/** Messages the popup and settings page send the background. */
export type Request =
  | { type: "status" }
  | { type: "refresh" }
  | { type: "pair"; code?: string }
  | { type: "flush" };

const DEFAULT_CAPTURE: CaptureSettings = { paused: false, plugins: {} };

/** Whether this plugin backs up: the user switched it on. With none on, the extension is only the saver. */
export const isOn = (c: CaptureSettings, id: string) => !!c.plugins[id]?.on;

export async function captureSettings(): Promise<CaptureSettings> {
  const stored = await browser.storage.local.get(["capture", "catalog"]);
  const { on, ...rest } = (stored.capture ?? {}) as Partial<CaptureSettings> & { on?: boolean };
  const settings = { ...DEFAULT_CAPTURE, ...rest };
  if (on === undefined) return settings;
  // Before each platform had its own switch, one switch covered them all. Off there, whether switched off or never set
  // up, means every platform is decided off, so nothing starts backing up again and none is offered again.
  if (!on) {
    const ids = [...Object.keys(settings.plugins), ...((stored.catalog as CatalogPlugin[] | undefined) ?? []).map((p) => p.id)];
    settings.plugins = Object.fromEntries(ids.map((id) => [id, { on: false }]));
  }
  await browser.storage.local.set({ capture: settings });
  return settings;
}

export async function updateCapture(patch: (c: CaptureSettings) => CaptureSettings) {
  const next = patch(await captureSettings());
  await browser.storage.local.set({ capture: next });
  return next;
}

export async function catalog(): Promise<CatalogPlugin[]> {
  const { catalog } = await browser.storage.local.get("catalog");
  return (catalog as CatalogPlugin[] | undefined) ?? [];
}

/**
 * Whether user scripts can run. Chrome 138+ needs the extension's "Allow user scripts" switch, and the namespace throws
 * until then. Earlier versions needed Developer mode instead; setup guides only the switch, so older Chromium is only the
 * saver. Firefox grants it as an optional permission.
 */
export async function userScriptsState(): Promise<UserScripts> {
  if (import.meta.env.FIREFOX) {
    const granted = await browser.permissions.contains({ permissions: ["userScripts"] }).catch(() => false);
    if (!granted) return "off";
  }
  try {
    if (!import.meta.env.FIREFOX && (chromeVersion() ?? 138) < 138) return "unsupported";
    // Chrome hides the namespace until the switch is on.
    if (!browser.userScripts) return "off";
    await browser.userScripts.getScripts();
    return "on";
  } catch {
    return "off";
  }
}

/** Host permission patterns can't carry a path, so "https://x.com/i/*" asks for "https://x.com/*". */
export const originsOf = (patterns: string[]) => [...new Set(patterns.map((m) => m.replace(/^([^:]+:\/\/[^/]+)\/.*$/, "$1/*")))];

const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

function patternRegExp(pattern: string) {
  const [, scheme = "", host = "", path = ""] = pattern.match(/^(\*|https?):\/\/([^/]*)(\/.*)$/) ?? [];
  const schemePart = scheme === "*" ? "https?" : esc(scheme);
  const hostPart = host === "*" ? "[^/]*" : host.startsWith("*.") ? `([^/]*\\.)?${esc(host.slice(2))}` : esc(host);
  const pathPart = path.split("*").map(esc).join(".*");
  return new RegExp(`^${schemePart}://${hostPart}(:\\d+)?${pathPart}$`);
}

/** The plugin that captures on a page URL, the way the browser decides where to inject it. */
export const pluginForUrl = (url: string | undefined, plugins: CatalogPlugin[]) =>
  url && /^https?:/.test(url) ? plugins.find((p) => p.matches.some((m) => patternRegExp(m).test(url))) : undefined;
