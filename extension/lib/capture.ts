/** Capture state shared by the background, the popup and the settings page. All of it lives in storage.local. */

/** The capture API version this build's runtime implements; a bundle built for a newer one waits for an extension update. */
export const RUNTIME = 1;

export interface Feed { id: string; name: string; icon?: string }

/** One plugin the backend can capture, as GET /api/capture/scripts lists it. */
export interface CatalogPlugin {
  id: string;
  name: string;
  hash: string;
  runtime: number;
  matches: string[];
  globs?: string[];
  instances?: { known?: string[]; detect?: { selector: string; attr?: string; startsWith?: string }[] };
  feeds: Feed[];
  backfill?: { feed: string; url: string; hint?: string }[];
}

export interface CaptureSettings {
  /** The user chose passive capture in setup; off means the extension is only the saver. */
  on: boolean;
  /** Stops sending without unregistering anything. */
  paused: boolean;
  plugins: Record<string, { on: boolean; instances?: string[] }>;
}

export interface Who { handle: string; name?: string; avatar?: string }

export interface CaptureRecord {
  id: string;
  plugin: string;
  bundle?: string;
  at: string;
  who?: Who;
  kind: "save" | "unsave" | "identify";
  feed?: string;
  item?: { externalId: string; url: string; text: string; [key: string]: unknown };
  handoff?: { handoff: true; url: string; title?: string };
  externalId?: string;
}

export type Connection = "ok" | "down" | "unpaired";
export type UserScripts = "on" | "off" | "unsupported";

export interface Status {
  server: string;
  connection: Connection;
  connectionError?: string;
  userScripts: UserScripts;
  capture: CaptureSettings;
  catalog: CatalogPlugin[];
  /** Plugins whose scripts are registered right now. */
  running: string[];
  /** Plugins switched on whose sites Chrome has not granted. */
  missingSites: string[];
  queued: number;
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

export const DEFAULT_CAPTURE: CaptureSettings = { on: false, paused: false, plugins: {} };

export async function captureSettings(): Promise<CaptureSettings> {
  const { capture } = await browser.storage.local.get("capture");
  return { ...DEFAULT_CAPTURE, ...(capture as Partial<CaptureSettings> | undefined) };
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
 * Whether user scripts can run. Chrome 138+ needs the extension's "Allow user scripts" switch, older Chrome needs Developer mode;
 * either way the namespace throws until then. Firefox grants it as an optional permission.
 */
export async function userScriptsState(): Promise<UserScripts> {
  if (import.meta.env.FIREFOX) {
    const granted = await browser.permissions.contains({ permissions: ["userScripts"] }).catch(() => false);
    if (!granted) return "off";
  }
  try {
    // Chrome hides the namespace until the switch is on, so a missing one is "off" there too; only very old Chrome lacks it.
    if (!browser.userScripts) return !import.meta.env.FIREFOX && Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1]) < 120 ? "unsupported" : "off";
    await browser.userScripts.getScripts();
    return "on";
  } catch {
    return "off";
  }
}

/** The sites a plugin runs on: its own match patterns and every self-hosted instance the user added. */
export const sitesOf = (p: CatalogPlugin, settings: CaptureSettings) => [...p.matches, ...(settings.plugins[p.id]?.instances ?? []).map((origin) => `${origin}/*`)];

/** Host permission patterns can't carry a path, so "https://x.com/i/*" asks for "https://x.com/*". */
export const originsOf = (patterns: string[]) => [...new Set(patterns.map((m) => m.replace(/^([^:]+:\/\/[^/]+)\/.*$/, "$1/*")))];

function patternRegExp(pattern: string) {
  if (pattern === "<all_urls>") return /^(https?|file|ftp):\/\//;
  const [, scheme = "", host = "", path = ""] = pattern.match(/^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/) ?? [];
  const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const schemePart = scheme === "*" ? "https?" : esc(scheme);
  const hostPart = host === "*" ? "[^/]*" : host.startsWith("*.") ? `([^/]*\\.)?${esc(host.slice(2))}` : esc(host);
  const pathPart = path.split("*").map(esc).join(".*");
  return new RegExp(`^${schemePart}://${hostPart}(:\\d+)?${pathPart}$`);
}

const globRegExp = (glob: string) => new RegExp(`^${glob.split("*").map((s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\?/g, ".")).join(".*")}$`);

/** Whether a page URL is one this plugin captures on, the way the browser decides where to inject it. */
export function pluginForUrl(url: string | undefined, plugins: CatalogPlugin[], settings: CaptureSettings) {
  if (!url || !/^https?:/.test(url)) return;
  return plugins.find((p) => sitesOf(p, settings).some((m) => patternRegExp(m).test(url)) && (!p.globs?.length || p.globs.some((g) => globRegExp(g).test(url))));
}
