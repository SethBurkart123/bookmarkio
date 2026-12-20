import { createHash, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import { HOME } from "../paths";
import { store } from "../store";
import { resolveYtdlp, ytdlpVersion, type ResolveYtdlpOptions, type YtdlpSource } from "./ytdlp";

export const DEFAULT_CHANNEL_URL = "https://github.com/SethBurkart123/bookmarkio/releases/latest/download";

/**
 * Ed25519 SPKI PEM public key used to verify signed OTA manifests.
 * Override via BOOKMARKIO_OTA_PUBLIC_KEY env var or createUpdater({ publicKeyPem }) for testing.
 */
export const OTA_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAUSNg36cSBs+C1fkhS6SiDjHXGSXLO5/8/idQdBSr+lc=
-----END PUBLIC KEY-----`;

export type OtaPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "darwin-universal"
  | "linux-x64"
  | "win32-x64";

export interface OtaAsset {
  version: string;
  url: string; // relative to channelUrl (e.g., "plugins/x.ts" or "yt-dlp-macos") or same-origin HTTPS
  sha256: string;
  bytes?: number;
  platform?: OtaPlatform;
}

export interface OtaManifestPayload {
  schema: 1;
  publishedAt: string;
  minAppVersion?: string;
  plugins: Record<string, OtaAsset>; // keyed by plugin id matching /^[a-z0-9-]+$/
  tools?: { ytdlp?: OtaAsset };
}

export interface SignedOtaManifest {
  payload: string; // canonical JSON string of OtaManifestPayload
  signature: string; // base64 Ed25519 signature over Buffer.from(payload, "utf8")
}

export interface UpdateSettings {
  autoUpdatePlugins: boolean;
  autoUpdateApp: boolean;
  channelUrl: string;
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = {
  autoUpdatePlugins: true,
  autoUpdateApp: true,
  channelUrl: DEFAULT_CHANNEL_URL,
};

export interface InstalledOtaPlugin {
  version: string;
  sha256: string;
  updatedAt: string;
}

export interface AppUpdateAvailable {
  version: string;
  notes?: string;
  ready?: boolean;
}

export interface AppUpdateInfo {
  available: boolean;
  version?: string;
  currentVersion?: string;
  notes?: string;
  ready?: boolean;
  downloading?: boolean;
  error?: string;
}

export interface DesktopUpdaterBridge {
  status(): Promise<AppUpdateInfo>;
  check(): Promise<AppUpdateInfo>;
  install(): Promise<{ ok: boolean; restarting?: boolean; error?: string }>;
}

export interface UpdateState {
  settings: UpdateSettings;
  checking: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  appVersion: string;
  appUpdateAvailable: AppUpdateAvailable | null;
  ytdlp: {
    path: string | null;
    source: YtdlpSource;
    version: string | null;
  };
  otaPlugins: Record<string, InstalledOtaPlugin>;
  updatedPluginsCount: number;
}

export interface CheckResult {
  checkedAt: string;
  updatedPlugins: string[];
  updatedYtdlp: boolean;
  skipped?: boolean;
  error?: string;
}

export interface Updater {
  state(): UpdateState;
  refreshStatus(): Promise<UpdateState>;
  updateSettings(patch: Partial<UpdateSettings>): UpdateState;
  checkNow(opts?: { force?: boolean }): Promise<CheckResult>;
  installAppUpdate(): Promise<{ ok: boolean; restarting?: boolean; error?: string }>;
  start(): void;
  stop(): void;
}

export interface UpdaterOptions {
  home?: string;
  otaPluginsDir?: string;
  toolsDir?: string;
  publicKeyPem?: string;
  appVersion?: string;
  settingsKey?: string;
  metaKey?: string;
  desktopUpdaterUrl?: string;
  desktopUpdater?: DesktopUpdaterBridge;
  initialDelayMs?: number;
  pollIntervalMs?: number;
  fetch?: typeof fetch;
  ytdlpOptions?: ResolveYtdlpOptions;
  onPluginsUpdated?: (ids: string[]) => void | Promise<void>;
  onYtdlpUpdated?: (path: string, version: string | null) => void | Promise<void>;
}

const PLUGIN_ID_RE = /^[a-z0-9-]+$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_PLUGIN_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_YTDLP_BYTES = 150 * 1024 * 1024; // 150 MB
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024; // 2 MB
const DEFAULT_INITIAL_DELAY_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

const OtaPlatformSchema = z.enum([
  "darwin-arm64",
  "darwin-x64",
  "darwin-universal",
  "linux-x64",
  "win32-x64",
]);

const OtaAssetSchema = z.object({
  version: z.string().min(1).max(128),
  url: z.string().min(1).max(2048),
  sha256: z.string().regex(SHA256_RE, "Invalid SHA-256 hex digest"),
  bytes: z.number().int().positive().optional(),
  platform: OtaPlatformSchema.optional(),
});

const OtaManifestPayloadSchema = z.object({
  schema: z.literal(1),
  publishedAt: z.string().min(1),
  minAppVersion: z.string().min(1).optional(),
  plugins: z.record(z.string(), OtaAssetSchema),
  tools: z.object({ ytdlp: OtaAssetSchema.optional() }).optional(),
});

const SignedOtaManifestSchema = z.object({
  payload: z.string().min(1),
  signature: z.string().min(1),
});

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
}

export function isValidChannelUrl(value: string): boolean {
  const parsed = URL.parse(value);
  if (!parsed) return false;
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) return true;
  return false;
}

/** Resolves an asset URL relative to channelUrl, rejecting traversal or cross-origin redirects at definition time. */
export function resolveAssetUrl(channelUrl: string, assetUrl: string): URL {
  if (!isValidChannelUrl(channelUrl)) {
    throw new Error(`Invalid update channel URL: ${channelUrl}`);
  }
  if (!assetUrl || /[\r\n\\]/.test(assetUrl)) {
    throw new Error(`Invalid asset URL: ${assetUrl}`);
  }
  const base = new URL(channelUrl.endsWith("/") ? channelUrl : `${channelUrl}/`);
  let resolved: URL;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(assetUrl)) {
    resolved = new URL(assetUrl);
  } else {
    if (assetUrl.startsWith("//")) {
      throw new Error(`Protocol-relative asset URL is not allowed: ${assetUrl}`);
    }
    const cleanRel = assetUrl.replace(/^\/+/, "");
    if (cleanRel.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
      throw new Error(`Unsafe relative asset URL: ${assetUrl}`);
    }
    resolved = new URL(cleanRel, base);
  }
  if (resolved.origin !== base.origin) {
    throw new Error(`Asset URL must match channel origin (${base.origin}): ${resolved.href}`);
  }
  if (resolved.protocol !== "https:" && !(resolved.protocol === "http:" && isLoopbackHost(resolved.hostname))) {
    throw new Error(`Disallowed asset protocol: ${resolved.protocol}`);
  }
  return resolved;
}

/**
 * Verifies an Ed25519-signed OTA manifest and validates its schema and plugin identifiers.
 * Fails closed on invalid signature, bad key, malformed schema, or path-traversal plugin ids.
 */
export function verifySignedManifest(signed: SignedOtaManifest, publicKeyPem?: string): OtaManifestPayload {
  const envelope = SignedOtaManifestSchema.safeParse(signed);
  if (!envelope.success) {
    throw new Error("Malformed signed OTA manifest");
  }

  const pem = (publicKeyPem ?? process.env.BOOKMARKIO_OTA_PUBLIC_KEY ?? OTA_PUBLIC_KEY_PEM).trim();
  if (!pem || pem.includes("REPLACE_WITH_ED25519")) {
    throw new Error("OTA public key is not configured");
  }

  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    throw new Error("Invalid OTA public key");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("OTA public key must be an Ed25519 key");
  }

  const sigBytes = Buffer.from(envelope.data.signature, "base64");
  if (sigBytes.length !== 64) {
    throw new Error("Invalid OTA manifest signature length");
  }

  const payloadBytes = Buffer.from(envelope.data.payload, "utf8");
  const ok = verify(null, payloadBytes, key, sigBytes);
  if (!ok) {
    throw new Error("Invalid OTA manifest signature");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(envelope.data.payload);
  } catch {
    throw new Error("Invalid JSON in OTA manifest payload");
  }

  const parsed = OtaManifestPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`Invalid OTA manifest schema: ${z.prettifyError(parsed.error)}`);
  }

  // Strictly validate every plugin id to prevent path traversal or prototype pollution.
  const safePlugins: Record<string, OtaAsset> = {};
  for (const [id, asset] of Object.entries(parsed.data.plugins)) {
    if (!PLUGIN_ID_RE.test(id)) {
      throw new Error(`Invalid plugin id in OTA manifest: ${id}`);
    }
    safePlugins[id] = asset;
  }

  return {
    ...parsed.data,
    plugins: safePlugins,
  };
}

function sha256Hex(data: Uint8Array | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function digestsEqual(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), "utf8");
  const right = Buffer.from(b.toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split("-")[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split("-")[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function matchesPlatform(platform?: OtaPlatform): boolean {
  if (!platform) return true;
  if (platform === "darwin-universal") return process.platform === "darwin";
  return platform === `${process.platform}-${process.arch}`;
}

function readDefaultAppVersion(): string {
  if (process.env.BOOKMARKIO_APP_VERSION?.trim()) {
    return process.env.BOOKMARKIO_APP_VERSION.trim();
  }
  for (const rel of ["../../desktop/electrobun.config.ts", "../../package.json"]) {
    try {
      const p = join(import.meta.dir, rel);
      if (!existsSync(p)) continue;
      const text = readFileSync(p, "utf8");
      if (rel.endsWith(".json")) {
        const parsed = JSON.parse(text) as { version?: string };
        if (parsed.version) return parsed.version;
      } else {
        const m = text.match(/version\s*:\s*["']([^"']+)["']/);
        if (m?.[1]) return m[1];
      }
    } catch {
      // ignore
    }
  }
  return "0.0.1";
}

function createHttpDesktopUpdater(baseUrl: string, fetchImpl: typeof fetch, token = process.env.BOOKMARKIO_DESKTOP_UPDATER_TOKEN): DesktopUpdaterBridge {
  const normalized = baseUrl.replace(/\/+$/, "");
  async function call<T>(method: "GET" | "POST", path: string): Promise<T> {
    const headers: Record<string, string> = {};
    if (method === "POST") headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(`${normalized}${path}`, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: method === "POST" ? "{}" : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`Desktop updater ${method} ${path} failed (${res.status})`);
    }
    return (await res.json()) as T;
  }
  return {
    status: () => call<AppUpdateInfo>("GET", "/status"),
    check: () => call<AppUpdateInfo>("POST", "/check"),
    install: () => call<{ ok: boolean; restarting?: boolean; error?: string }>("POST", "/install"),
  };
}

async function fetchBytes(fetchImpl: typeof fetch, url: URL, maxBytes: number): Promise<Uint8Array> {
  const res = await fetchImpl(url.href, {
    headers: { "user-agent": "Bookmarkio-Updater/1" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status} downloading ${url.pathname}`);
  }
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel();
    throw new Error(`Asset exceeds max allowed size (${maxBytes} bytes)`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error(`Asset exceeds max allowed size (${maxBytes} bytes)`);
  }
  return buf;
}

async function atomicWriteVerified(
  targetDir: string,
  fileName: string,
  bytes: Uint8Array,
  expectedSha256: string,
  expectedBytes?: number,
  mode?: number,
): Promise<string> {
  if (expectedBytes !== undefined && bytes.byteLength !== expectedBytes) {
    throw new Error(`Size mismatch for ${fileName}: expected ${expectedBytes}, got ${bytes.byteLength}`);
  }
  const actualSha = sha256Hex(bytes);
  if (!digestsEqual(actualSha, expectedSha256)) {
    throw new Error(`SHA-256 mismatch for ${fileName}: expected ${expectedSha256}, got ${actualSha}`);
  }

  const root = resolve(targetDir);
  const dest = resolve(root, fileName);
  if (!dest.startsWith(root + sep)) {
    throw new Error(`Refused path outside target directory: ${fileName}`);
  }

  await mkdir(root, { recursive: true });
  const tmp = join(root, `.${fileName}.${crypto.randomUUID()}.tmp`);
  try {
    await Bun.write(tmp, bytes);
    if (mode !== undefined) {
      await chmod(tmp, mode);
    }
    await rename(tmp, dest);
    return dest;
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

interface PersistedMeta {
  lastCheckedAt: string | null;
  otaPlugins: Record<string, InstalledOtaPlugin>;
}

export function createUpdater(opts: UpdaterOptions = {}): Updater {
  const home = opts.home ?? HOME;
  const otaPluginsDir = opts.otaPluginsDir ?? join(home, "ota-plugins");
  const toolsDir = opts.toolsDir ?? join(home, "tools");
  const settingsKey = opts.settingsKey ?? "updates";
  const metaKey = opts.metaKey ?? `${settingsKey}:meta`;
  const fetchImpl = opts.fetch ?? fetch;
  const appVersion = opts.appVersion ?? readDefaultAppVersion();
  const initialDelayMs = opts.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const desktopUrl = opts.desktopUpdaterUrl ?? process.env.BOOKMARKIO_DESKTOP_UPDATER_URL;
  const desktopUpdater = opts.desktopUpdater ?? (desktopUrl ? createHttpDesktopUpdater(desktopUrl, fetchImpl) : undefined);

  const loadSettings = (): UpdateSettings => {
    const saved = store.setting<Partial<UpdateSettings>>(settingsKey, {});
    return {
      autoUpdatePlugins: typeof saved.autoUpdatePlugins === "boolean" ? saved.autoUpdatePlugins : DEFAULT_UPDATE_SETTINGS.autoUpdatePlugins,
      autoUpdateApp: typeof saved.autoUpdateApp === "boolean" ? saved.autoUpdateApp : DEFAULT_UPDATE_SETTINGS.autoUpdateApp,
      channelUrl: typeof saved.channelUrl === "string" && isValidChannelUrl(saved.channelUrl)
        ? saved.channelUrl
        : DEFAULT_UPDATE_SETTINGS.channelUrl,
    };
  };

  const loadMeta = (): PersistedMeta => {
    const saved = store.setting<Partial<PersistedMeta>>(metaKey, {});
    return {
      lastCheckedAt: typeof saved.lastCheckedAt === "string" ? saved.lastCheckedAt : null,
      otaPlugins: saved.otaPlugins && typeof saved.otaPlugins === "object" ? saved.otaPlugins : {},
    };
  };

  let settings = loadSettings();
  let meta = loadMeta();
  let checking = false;
  let lastError: string | null = null;
  let appUpdateAvailable: AppUpdateAvailable | null = null;
  let ytdlpCached: { path: string | null; source: YtdlpSource; version: string | null } = {
    path: null,
    source: "missing",
    version: null,
  };
  let ytdlpProbeInFlight: Promise<void> | null = null;
  let checkInFlight: Promise<CheckResult> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;

  const ytdlpResolveOpts = (): ResolveYtdlpOptions => ({
    home,
    ...opts.ytdlpOptions,
  });

  const syncYtdlpResolution = () => {
    const resolved = resolveYtdlp(ytdlpResolveOpts());
    if (resolved.path !== ytdlpCached.path || resolved.source !== ytdlpCached.source) {
      ytdlpCached = { path: resolved.path, source: resolved.source, version: resolved.path === ytdlpCached.path ? ytdlpCached.version : null };
    }
    return resolved;
  };

  const probeYtdlp = async (): Promise<void> => {
    if (ytdlpProbeInFlight) return ytdlpProbeInFlight;
    ytdlpProbeInFlight = (async () => {
      const resolved = resolveYtdlp(ytdlpResolveOpts());
      const version = resolved.path ? await ytdlpVersion(resolved.path) : null;
      ytdlpCached = { path: resolved.path, source: resolved.source, version };
    })().finally(() => {
      ytdlpProbeInFlight = null;
    });
    return ytdlpProbeInFlight;
  };

  const applyAppUpdateInfo = (info: AppUpdateInfo | null) => {
    if (info?.available && info.version) {
      appUpdateAvailable = {
        version: info.version,
        notes: info.notes,
        ready: info.ready,
      };
    } else if (info && !info.available) {
      appUpdateAvailable = null;
    }
  };

  const persistMeta = () => {
    store.setSetting(metaKey, meta);
  };

  // Seed initial yt-dlp resolution synchronously and probe version asynchronously.
  syncYtdlpResolution();
  void probeYtdlp();

  const snapshot = (): UpdateState => {
    syncYtdlpResolution();
    // Prune metadata for any OTA plugin file that was manually removed from disk.
    const activeOta: Record<string, InstalledOtaPlugin> = {};
    for (const [id, info] of Object.entries(meta.otaPlugins)) {
      if (existsSync(join(otaPluginsDir, `${id}.ts`))) {
        activeOta[id] = info;
      }
    }
    return {
      settings: { ...settings },
      checking,
      lastCheckedAt: meta.lastCheckedAt,
      lastError,
      appVersion,
      appUpdateAvailable: appUpdateAvailable ? { ...appUpdateAvailable } : null,
      ytdlp: { ...ytdlpCached },
      otaPlugins: activeOta,
      updatedPluginsCount: Object.keys(activeOta).length,
    };
  };

  const refreshStatus = async (): Promise<UpdateState> => {
    await probeYtdlp();
    if (desktopUpdater) {
      try {
        applyAppUpdateInfo(await desktopUpdater.status());
      } catch {
        // Desktop bridge may not be running in headless server mode.
      }
    }
    return snapshot();
  };

  const updateSettings = (patch: Partial<UpdateSettings>): UpdateState => {
    const next: UpdateSettings = { ...settings };
    if (patch.autoUpdatePlugins !== undefined) {
      next.autoUpdatePlugins = Boolean(patch.autoUpdatePlugins);
    }
    if (patch.autoUpdateApp !== undefined) {
      next.autoUpdateApp = Boolean(patch.autoUpdateApp);
    }
    if (patch.channelUrl !== undefined) {
      const trimmed = patch.channelUrl.trim();
      if (!isValidChannelUrl(trimmed)) {
        throw new Error("channelUrl must be https:// or localhost/127.0.0.1 http://");
      }
      next.channelUrl = trimmed;
    }
    settings = next;
    store.setSetting(settingsKey, settings);
    return snapshot();
  };

  const checkNow = async (checkOpts?: { force?: boolean }): Promise<CheckResult> => {
    const force = checkOpts?.force ?? true;

    // Background polling MUST perform zero network calls when disabled.
    if (!force && !settings.autoUpdatePlugins && !settings.autoUpdateApp) {
      return { checkedAt: new Date().toISOString(), updatedPlugins: [], updatedYtdlp: false, skipped: true };
    }

    if (checkInFlight) return checkInFlight;

    checkInFlight = (async (): Promise<CheckResult> => {
      checking = true;
      const checkedAt = new Date().toISOString();
      const updatedPlugins: string[] = [];
      let updatedYtdlp = false;
      const errors: string[] = [];

      try {
        const shouldCheckOta = force || settings.autoUpdatePlugins;
        const shouldCheckApp = force || settings.autoUpdateApp;

        if (shouldCheckOta) {
          try {
            const manifestUrl = resolveAssetUrl(settings.channelUrl, "ota-manifest.json");
            const manifestBytes = await fetchBytes(fetchImpl, manifestUrl, MAX_MANIFEST_BYTES);
            const signed = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as SignedOtaManifest;
            const manifest = verifySignedManifest(signed, opts.publicKeyPem);

            if (manifest.minAppVersion && compareSemver(appVersion, manifest.minAppVersion) < 0) {
              errors.push(`Updates require app version ${manifest.minAppVersion} or newer (current: ${appVersion})`);
            } else {
              // 1. Update plugins
              for (const [id, asset] of Object.entries(manifest.plugins)) {
                const targetPath = join(otaPluginsDir, `${id}.ts`);
                if (existsSync(targetPath)) {
                  const existingBytes = await Bun.file(targetPath).bytes();
                  if (digestsEqual(sha256Hex(existingBytes), asset.sha256)) {
                    if (!meta.otaPlugins[id]) {
                      meta.otaPlugins[id] = { version: asset.version, sha256: asset.sha256.toLowerCase(), updatedAt: checkedAt };
                    }
                    continue;
                  }
                }
                const assetUrl = resolveAssetUrl(settings.channelUrl, asset.url);
                const bytes = await fetchBytes(fetchImpl, assetUrl, MAX_PLUGIN_BYTES);
                await atomicWriteVerified(otaPluginsDir, `${id}.ts`, bytes, asset.sha256, asset.bytes);
                meta.otaPlugins[id] = {
                  version: asset.version,
                  sha256: asset.sha256.toLowerCase(),
                  updatedAt: checkedAt,
                };
                updatedPlugins.push(id);
              }

              // 2. Update yt-dlp if included for this platform
              const ytdlpAsset = manifest.tools?.ytdlp;
              if (ytdlpAsset && matchesPlatform(ytdlpAsset.platform)) {
                const targetPath = join(toolsDir, "yt-dlp");
                let alreadyCurrent = false;
                if (existsSync(targetPath)) {
                  const existingBytes = await Bun.file(targetPath).bytes();
                  alreadyCurrent = digestsEqual(sha256Hex(existingBytes), ytdlpAsset.sha256);
                }
                if (!alreadyCurrent) {
                  const assetUrl = resolveAssetUrl(settings.channelUrl, ytdlpAsset.url);
                  const bytes = await fetchBytes(fetchImpl, assetUrl, MAX_YTDLP_BYTES);
                  await atomicWriteVerified(toolsDir, "yt-dlp", bytes, ytdlpAsset.sha256, ytdlpAsset.bytes, 0o755);
                  updatedYtdlp = true;
                }
              }
            }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }

        if (shouldCheckApp && desktopUpdater) {
          try {
            const info = await desktopUpdater.check();
            applyAppUpdateInfo(info);
            if (info.error) errors.push(info.error);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }

        if (updatedPlugins.length > 0) {
          await opts.onPluginsUpdated?.(updatedPlugins);
        }

        if (updatedYtdlp) {
          await probeYtdlp();
          await opts.onYtdlpUpdated?.(join(toolsDir, "yt-dlp"), ytdlpCached.version);
        } else {
          await probeYtdlp();
        }

        meta.lastCheckedAt = checkedAt;
        persistMeta();
        lastError = errors.length > 0 ? errors.join("; ") : null;

        return {
          checkedAt,
          updatedPlugins,
          updatedYtdlp,
          ...(lastError ? { error: lastError } : {}),
        };
      } finally {
        checking = false;
        checkInFlight = null;
      }
    })();

    return checkInFlight;
  };

  const installAppUpdate = async (): Promise<{ ok: boolean; restarting?: boolean; error?: string }> => {
    if (!desktopUpdater) {
      return { ok: false, error: "Desktop app updater is not available in server-only mode" };
    }
    try {
      const res = await desktopUpdater.install();
      if (!res.ok && res.error) lastError = res.error;
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      return { ok: false, error: msg };
    }
  };

  const runScheduledCheck = () => {
    if (!settings.autoUpdatePlugins && !settings.autoUpdateApp) return;
    void checkNow({ force: false }).catch((err) => {
      console.warn("updates: background check failed:", err instanceof Error ? err.message : err);
    });
  };

  const start = () => {
    if (started) return;
    started = true;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      runScheduledCheck();
    }, initialDelayMs);
    initialTimer.unref?.();

    pollTimer = setInterval(() => {
      runScheduledCheck();
    }, pollIntervalMs);
    pollTimer.unref?.();
  };

  const stop = () => {
    started = false;
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  return {
    state: snapshot,
    refreshStatus,
    updateSettings,
    checkNow,
    installAppUpdate,
    start,
    stop,
  };
}
