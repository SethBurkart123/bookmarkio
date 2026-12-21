import { accessSync, constants, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME } from "../paths";

/** Always passed to yt-dlp so it never self-updates from GitHub or reads stray user configs. */
export const YTDLP_SAFE_FLAGS = ["--no-update", "--ignore-config"] as const;

export type YtdlpSource = "ota" | "bundled" | "system" | "missing";

export type YtdlpResolution =
  | { path: string; source: "ota" | "bundled" | "system" }
  | { path: null; source: "missing" };

export interface ResolveYtdlpOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  bundledPaths?: string[];
  which?: (cmd: string) => string | null;
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function otaYtdlpPath(home = HOME): string {
  return join(home, "tools", "yt-dlp");
}

function defaultBundledPaths(): string[] {
  return [
    join(import.meta.dir, "../../bin/yt-dlp"),
    join(dirname(process.execPath), "bin/yt-dlp"),
    join(import.meta.dir, "../../desktop/server/bin/yt-dlp"),
  ];
}

/**
 * Resolves the yt-dlp binary in strict priority order:
 * 1. BOOKMARKIO_YTDLP env override (dev/tests)
 * 2. OTA-updated binary in <HOME>/tools/yt-dlp
 * 3. Bundled binary shipped inside the app
 * 4. System PATH fallback ONLY when NODE_ENV !== "production"
 */
export function resolveYtdlp(opts: ResolveYtdlpOptions = {}): YtdlpResolution {
  const env = opts.env ?? process.env;
  const home = opts.home ?? HOME;

  const override = env.BOOKMARKIO_YTDLP?.trim();
  if (override && isExecutableFile(override)) {
    return { path: override, source: "bundled" };
  }

  const otaPath = otaYtdlpPath(home);
  if (isExecutableFile(otaPath)) {
    return { path: otaPath, source: "ota" };
  }

  const bundledCandidates = opts.bundledPaths ?? defaultBundledPaths();
  for (const candidate of bundledCandidates) {
    if (isExecutableFile(candidate)) {
      return { path: candidate, source: "bundled" };
    }
  }

  if (env.NODE_ENV !== "production") {
    const which = opts.which ?? ((cmd: string) => Bun.which(cmd));
    const systemPath = which("yt-dlp");
    if (systemPath && isExecutableFile(systemPath)) {
      return { path: systemPath, source: "system" };
    }
  }

  return { path: null, source: "missing" };
}

/** Runs yt-dlp --version with YTDLP_SAFE_FLAGS and returns the trimmed version string or null. */
export async function ytdlpVersion(binPath: string, timeoutMs = 5000): Promise<string | null> {
  if (!binPath || !isExecutableFile(binPath)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = Bun.spawn([binPath, ...YTDLP_SAFE_FLAGS, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const exited = await Promise.race([
      proc.exited,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // ignore
          }
          resolve("timeout");
        }, timeoutMs);
      }),
    ]);
    if (exited !== 0) return null;
    const out = (await new Response(proc.stdout).text()).trim();
    const firstLine = out.split(/\r?\n/, 1)[0]?.trim();
    return firstLine || null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
