#!/usr/bin/env bun
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  verifySignedManifest,
  type OtaAsset,
  type OtaManifestPayload,
  type OtaPlatform,
  type SignedOtaManifest,
} from "../src/updates/index";
import { ytdlpVersion } from "../src/updates/ytdlp";

const PLUGIN_ID_RE = /^[a-z0-9-]+$/;
const DEFAULT_OUT = "dist/ota";
const DEFAULT_KEY = "~/.config/bookmarkio-release/ota-signing.pem";
const DEFAULT_REPO = "SethBurkart123/bookmarkio";
const VALID_PLATFORMS: readonly OtaPlatform[] = [
  "darwin-arm64",
  "darwin-x64",
  "darwin-universal",
  "linux-x64",
  "win32-x64",
];

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

function sha256Hex(data: Uint8Array | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function defaultReleaseVersion(): string {
  const proc = Bun.spawnSync(["git", "rev-parse", "--short=10", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  const sha = proc.exitCode === 0 ? proc.stdout.toString("utf8").trim() : "";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "Z");
  return sha ? `${stamp}-${sha}` : stamp;
}

export interface PublishOtaOptions {
  outDir: string;
  keyPath: string;
  pluginsDir: string;
  ytdlpPath?: string;
  platform: OtaPlatform;
  version: string;
  minAppVersion?: string;
  layout: "flat" | "nested";
}

export interface PublishOtaResult {
  manifestPath: string;
  signed: SignedOtaManifest;
  payload: OtaManifestPayload;
  assetFiles: string[];
  publicKeyPem: string;
}

export async function buildSignedOtaRelease(opts: PublishOtaOptions): Promise<PublishOtaResult> {
  const keyFile = resolve(expandHome(opts.keyPath));
  if (!existsSync(keyFile)) {
    throw new Error(`Ed25519 private signing key not found: ${keyFile}`);
  }
  const privateKey = createPrivateKey(readFileSync(keyFile, "utf8"));
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error(`Signing key must be Ed25519 (got ${privateKey.asymmetricKeyType ?? "unknown"})`);
  }
  const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();

  const outDir = resolve(expandHome(opts.outDir));
  const pluginsDir = resolve(expandHome(opts.pluginsDir));
  if (!existsSync(pluginsDir)) {
    throw new Error(`Plugins directory not found: ${pluginsDir}`);
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  if (opts.layout === "nested") {
    mkdirSync(join(outDir, "plugins"), { recursive: true });
  }

  const assetFiles: string[] = [];
  const plugins: Record<string, OtaAsset> = {};

  const entries = readdirSync(pluginsDir)
    .filter((name) => name.endsWith(".ts"))
    .sort((a, b) => a.localeCompare(b));

  for (const fileName of entries) {
    const src = join(pluginsDir, fileName);
    const st = statSync(src, { throwIfNoEntry: false });
    if (!st || !st.isFile()) continue;

    const id = fileName.slice(0, -3);
    if (!PLUGIN_ID_RE.test(id)) continue;

    const bytes = await Bun.file(src).bytes();
    const sha256 = sha256Hex(bytes);
    const relUrl = opts.layout === "flat" ? `plugin-${id}.ts` : `plugins/${id}.ts`;
    const dest = join(outDir, relUrl);
    await copyFile(src, dest);
    assetFiles.push(dest);

    plugins[id] = {
      version: opts.version,
      url: relUrl,
      sha256,
      bytes: bytes.byteLength,
    };
  }

  let tools: OtaManifestPayload["tools"];
  if (opts.ytdlpPath) {
    const ytdlpSrc = resolve(expandHome(opts.ytdlpPath));
    if (!existsSync(ytdlpSrc)) {
      throw new Error(`Staged yt-dlp binary not found: ${ytdlpSrc}`);
    }
    const bytes = await Bun.file(ytdlpSrc).bytes();
    const sha256 = sha256Hex(bytes);
    const detectedVersion = (await ytdlpVersion(ytdlpSrc)) ?? opts.version;
    const assetName = opts.platform.startsWith("darwin-")
      ? "yt-dlp-macos"
      : `yt-dlp-${opts.platform}`;
    const relUrl = opts.layout === "flat" ? assetName : `tools/${assetName}`;
    const dest = join(outDir, relUrl);
    if (opts.layout === "nested") {
      await mkdir(join(outDir, "tools"), { recursive: true });
    }
    await copyFile(ytdlpSrc, dest);
    assetFiles.push(dest);

    tools = {
      ytdlp: {
        version: detectedVersion,
        url: relUrl,
        sha256,
        bytes: bytes.byteLength,
        platform: opts.platform,
      },
    };
  }

  const payloadObj: OtaManifestPayload = {
    schema: 1,
    publishedAt: new Date().toISOString(),
    ...(opts.minAppVersion ? { minAppVersion: opts.minAppVersion } : {}),
    plugins,
    ...(tools ? { tools } : {}),
  };

  const payload = JSON.stringify(payloadObj);
  const signature = sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64");
  const signed: SignedOtaManifest = { payload, signature };

  // Self-verify before writing so a corrupt manifest is never published.
  verifySignedManifest(signed, publicKeyPem);

  const manifestPath = join(outDir, "ota-manifest.json");
  await Bun.write(manifestPath, `${JSON.stringify(signed, null, 2)}\n`);

  return {
    manifestPath,
    signed,
    payload: payloadObj,
    assetFiles,
    publicKeyPem,
  };
}

function parseArgs(argv: string[]) {
  let outDir = DEFAULT_OUT;
  let keyPath = DEFAULT_KEY;
  let ytdlpPath: string | undefined;
  let pluginsDir = join(import.meta.dir, "../plugins");
  let platform: OtaPlatform = "darwin-universal";
  let version = defaultReleaseVersion();
  let minAppVersion: string | undefined;
  let layout: "flat" | "nested" = "flat";
  let upload = false;
  let repo = DEFAULT_REPO;
  let tag: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value for ${arg}`);
      return val;
    };
    switch (arg) {
      case "--out":
        outDir = next();
        break;
      case "--key":
        keyPath = next();
        break;
      case "--ytdlp":
        ytdlpPath = next();
        break;
      case "--plugins-dir":
        pluginsDir = next();
        break;
      case "--platform": {
        const val = next() as OtaPlatform;
        if (!VALID_PLATFORMS.includes(val)) {
          throw new Error(`Invalid --platform "${val}". Expected one of: ${VALID_PLATFORMS.join(", ")}`);
        }
        platform = val;
        break;
      }
      case "--version":
        version = next();
        break;
      case "--min-app-version":
        minAppVersion = next();
        break;
      case "--layout": {
        const val = next();
        if (val !== "flat" && val !== "nested") {
          throw new Error(`Invalid --layout "${val}". Expected "flat" or "nested".`);
        }
        layout = val;
        break;
      }
      case "--upload":
        upload = true;
        break;
      case "--repo":
        repo = next();
        break;
      case "--tag":
        tag = next();
        break;
      case "-h":
      case "--help":
        console.log(`Usage: bun scripts/publish-ota.ts [options]

Options:
  --out <dir>              Output directory (default: ${DEFAULT_OUT})
  --key <pem>              Ed25519 private signing key PEM (default: ${DEFAULT_KEY})
  --ytdlp <path>           Optional staged yt-dlp binary to include
  --platform <platform>    yt-dlp target platform (default: darwin-universal)
  --plugins-dir <dir>      Plugins source directory (default: plugins)
  --version <ver>          Asset version string (default: UTC timestamp + git sha)
  --min-app-version <ver>  Optional minimum compatible app version
  --layout <flat|nested>   Asset layout (default: flat for GitHub Releases)
  --upload                 Upload manifest + assets via gh release
  --repo <owner/repo>      GitHub repository for --upload (default: ${DEFAULT_REPO})
  --tag <tag>              GitHub release tag for --upload (default: latest release or ota-latest)`);
        process.exit(0);
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { outDir, keyPath, ytdlpPath, pluginsDir, platform, version, minAppVersion, layout, upload, repo, tag };
}

function runGh(args: string[]): string {
  const proc = Bun.spawnSync(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString("utf8").trim();
    throw new Error(`gh ${args.join(" ")} failed (${proc.exitCode}): ${stderr}`);
  }
  return proc.stdout.toString("utf8").trim();
}

function uploadToGitHubRelease(repo: string, requestedTag: string | undefined, files: string[]) {
  if (!Bun.which("gh")) {
    throw new Error("gh CLI is required for --upload (https://cli.github.com)");
  }

  let tag = requestedTag;
  if (!tag) {
    const latest = Bun.spawnSync(["gh", "release", "view", "--repo", repo, "--json", "tagName", "-q", ".tagName"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (latest.exitCode === 0 && latest.stdout.toString("utf8").trim()) {
      tag = latest.stdout.toString("utf8").trim();
    } else {
      tag = "ota-latest";
      console.log(`Creating release ${tag} on ${repo}...`);
      runGh(["release", "create", tag, "--repo", repo, "--title", "Bookmarkio OTA Updates", "--notes", "Signed OTA plugin and yt-dlp updates."]);
    }
  } else {
    const exists = Bun.spawnSync(["gh", "release", "view", tag, "--repo", repo], { stdout: "pipe", stderr: "pipe" });
    if (exists.exitCode !== 0) {
      console.log(`Creating release ${tag} on ${repo}...`);
      runGh(["release", "create", tag, "--repo", repo, "--title", tag, "--notes", "Signed OTA plugin and yt-dlp updates."]);
    }
  }

  console.log(`Uploading ${files.length} assets to ${repo} release "${tag}"...`);
  runGh(["release", "upload", tag, ...files, "--repo", repo, "--clobber"]);
  console.log(`Uploaded to https://github.com/${repo}/releases/tag/${tag}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = await buildSignedOtaRelease(opts);
  const pluginCount = Object.keys(result.payload.plugins).length;
  console.log(
    `Built signed OTA manifest (${pluginCount} plugins${result.payload.tools?.ytdlp ? ` + yt-dlp ${result.payload.tools.ytdlp.version}` : ""}) -> ${result.manifestPath}`,
  );

  if (opts.upload) {
    if (opts.layout !== "flat") {
      throw new Error("--upload requires --layout flat (GitHub Releases only supports flat asset filenames)");
    }
    // Upload assets first, then ota-manifest.json last so clients never see a manifest pointing at missing assets.
    uploadToGitHubRelease(opts.repo, opts.tag, result.assetFiles);
    uploadToGitHubRelease(opts.repo, opts.tag, [result.manifestPath]);
    console.log(`Manifest uploaded (${basename(result.manifestPath)}).`);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
