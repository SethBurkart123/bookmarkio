import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { buildSignedOtaRelease } from "../scripts/publish-ota";
import {
  createUpdater,
  isValidChannelUrl,
  resolveAssetUrl,
  verifySignedManifest,
  type OtaManifestPayload,
  type SignedOtaManifest,
} from "../src/updates/index";
import { updateRoutes } from "../src/updates/routes";
import { resolveYtdlp, YTDLP_SAFE_FLAGS, ytdlpVersion } from "../src/updates/ytdlp";

function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    privateKey,
  };
}

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function signManifest(payloadObj: OtaManifestPayload, privateKey: ReturnType<typeof makeKeyPair>["privateKey"]): SignedOtaManifest {
  const payload = JSON.stringify(payloadObj);
  const signature = sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64");
  return { payload, signature };
}

function makeTempDir(prefix = "bookmarkio-ota-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeExecutable(filePath: string, script: string) {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, script, "utf8");
  chmodSync(filePath, 0o755);
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()!();
  }
});

describe("verifySignedManifest", () => {
  test("accepts a valid Ed25519-signed manifest", () => {
    const keys = makeKeyPair();
    const content = `export default { id: "x", name: "X", render: () => ({ blocks: [] }) };\n`;
    const manifest: OtaManifestPayload = {
      schema: 1,
      publishedAt: "2026-12-11T00:00:00.000Z",
      plugins: {
        x: { version: "1.0.0", url: "plugins/x.ts", sha256: sha256(content), bytes: content.length },
      },
    };
    const signed = signManifest(manifest, keys.privateKey);
    const verified = verifySignedManifest(signed, keys.publicKeyPem);
    expect(verified).toEqual(manifest);
  });

  test("rejects tampered payload", () => {
    const keys = makeKeyPair();
    const manifest: OtaManifestPayload = {
      schema: 1,
      publishedAt: "2026-12-11T00:00:00.000Z",
      plugins: {
        x: { version: "1.0.0", url: "plugins/x.ts", sha256: sha256("good") },
      },
    };
    const signed = signManifest(manifest, keys.privateKey);
    const tampered: SignedOtaManifest = {
      payload: signed.payload.replace("1.0.0", "1.0.1"),
      signature: signed.signature,
    };
    expect(() => verifySignedManifest(tampered, keys.publicKeyPem)).toThrow(/signature/i);
  });

  test("rejects wrong public key", () => {
    const keysA = makeKeyPair();
    const keysB = makeKeyPair();
    const manifest: OtaManifestPayload = {
      schema: 1,
      publishedAt: "2026-12-11T00:00:00.000Z",
      plugins: {},
    };
    const signed = signManifest(manifest, keysA.privateKey);
    expect(() => verifySignedManifest(signed, keysB.publicKeyPem)).toThrow(/signature/i);
  });

  test("rejects path-traversal plugin ids and invalid schema even if signed", () => {
    const keys = makeKeyPair();
    const traversalPayload = JSON.stringify({
      schema: 1,
      publishedAt: "2026-12-11T00:00:00.000Z",
      plugins: {
        "../evil": { version: "1.0.0", url: "plugins/evil.ts", sha256: sha256("x") },
      },
    });
    const signedTraversal: SignedOtaManifest = {
      payload: traversalPayload,
      signature: sign(null, Buffer.from(traversalPayload, "utf8"), keys.privateKey).toString("base64"),
    };
    expect(() => verifySignedManifest(signedTraversal, keys.publicKeyPem)).toThrow(/Invalid plugin id/i);

    const badSchemaPayload = JSON.stringify({
      schema: 2,
      publishedAt: "2026-12-11T00:00:00.000Z",
      plugins: {},
    });
    const signedBadSchema: SignedOtaManifest = {
      payload: badSchemaPayload,
      signature: sign(null, Buffer.from(badSchemaPayload, "utf8"), keys.privateKey).toString("base64"),
    };
    expect(() => verifySignedManifest(signedBadSchema, keys.publicKeyPem)).toThrow(/schema/i);
  });

  test("enforces channel URL and same-origin asset URL rules", () => {
    expect(isValidChannelUrl("https://github.com/SethBurkart123/bookmarkio/releases/latest/download")).toBe(true);
    expect(isValidChannelUrl("http://127.0.0.1:4747/ota")).toBe(true);
    expect(isValidChannelUrl("http://localhost:8080/ota")).toBe(true);
    expect(isValidChannelUrl("http://example.com/ota")).toBe(false);
    expect(isValidChannelUrl("file:///etc/passwd")).toBe(false);

    expect(() => resolveAssetUrl("https://releases.example.com/v1", "../escape.ts")).toThrow(/Unsafe relative/i);
    expect(() => resolveAssetUrl("https://releases.example.com/v1", "https://evil.example.com/x.ts")).toThrow(/origin/i);
    expect(resolveAssetUrl("https://releases.example.com/v1", "plugins/x.ts").href).toBe(
      "https://releases.example.com/v1/plugins/x.ts",
    );
  });
});

describe("createUpdater OTA downloads and atomic writes", () => {
  test("downloads signed plugin & yt-dlp, verifies SHA-256, writes atomically, and fires onPluginsUpdated", async () => {
    const keys = makeKeyPair();
    const home = makeTempDir();
    const otaPluginsDir = join(home, "ota-plugins");
    const toolsDir = join(home, "tools");

    let pluginBody = `// v1\nexport default { id: "sample", name: "Sample", render: () => ({ blocks: [] }) };\n`;
    const fakeYtdlpBody = `#!/bin/sh
echo "2026.12.11"
`;
    const hits: string[] = [];

    let currentManifest = signManifest(
      {
        schema: 1,
        publishedAt: "2026-12-11T00:00:00.000Z",
        plugins: {
          sample: { version: "1.0.0", url: "plugins/sample.ts", sha256: sha256(pluginBody), bytes: Buffer.byteLength(pluginBody) },
        },
        tools: {
          ytdlp: { version: "2026.12.11", url: "yt-dlp-bin", sha256: sha256(fakeYtdlpBody), bytes: Buffer.byteLength(fakeYtdlpBody) },
        },
      },
      keys.privateKey,
    );

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        hits.push(path);
        if (path === "/ota-manifest.json") return Response.json(currentManifest);
        if (path === "/plugins/sample.ts") return new Response(pluginBody);
        if (path === "/yt-dlp-bin") return new Response(fakeYtdlpBody);
        return new Response("not found", { status: 404 });
      },
    });
    cleanups.push(() => server.stop(true));

    const updatedBatches: string[][] = [];
    const updater = createUpdater({
      home,
      otaPluginsDir,
      toolsDir,
      publicKeyPem: keys.publicKeyPem,
      settingsKey: `updates-test-${crypto.randomUUID()}`,
      ytdlpOptions: { home, env: { NODE_ENV: "production" }, bundledPaths: [] },
      onPluginsUpdated: (ids) => {
        updatedBatches.push(ids);
      },
    });
    cleanups.push(() => updater.stop());
    updater.updateSettings({ channelUrl: `http://127.0.0.1:${server.port}` });

    const first = await updater.checkNow();
    expect(first.error).toBeUndefined();
    expect(first.updatedPlugins).toEqual(["sample"]);
    expect(first.updatedYtdlp).toBe(true);
    expect(updatedBatches).toEqual([["sample"]]);
    expect(readFileSync(join(otaPluginsDir, "sample.ts"), "utf8")).toBe(pluginBody);
    // No leftover .tmp files
    expect(readdirSync(otaPluginsDir)).toEqual(["sample.ts"]);
    // yt-dlp written with executable permissions and detected as OTA
    const ytdlpStat = statSync(join(toolsDir, "yt-dlp"));
    expect((ytdlpStat.mode & 0o111) !== 0).toBe(true);
    const state = updater.state();
    expect(state.ytdlp.source).toBe("ota");
    expect(state.ytdlp.version).toBe("2026.12.11");
    expect(state.updatedPluginsCount).toBe(1);

    // Second check with same manifest should NOT re-download plugin/yt-dlp or fire callback again.
    hits.length = 0;
    const second = await updater.checkNow();
    expect(second.updatedPlugins).toEqual([]);
    expect(second.updatedYtdlp).toBe(false);
    expect(updatedBatches).toEqual([["sample"]]);
    expect(hits).toEqual(["/ota-manifest.json"]);

    // New plugin version replaces file atomically and fires callback again.
    pluginBody = `// v2\nexport default { id: "sample", name: "Sample v2", render: () => ({ blocks: [] }) };\n`;
    currentManifest = signManifest(
      {
        schema: 1,
        publishedAt: "2026-12-11T01:00:00.000Z",
        plugins: {
          sample: { version: "1.1.0", url: "plugins/sample.ts", sha256: sha256(pluginBody) },
        },
      },
      keys.privateKey,
    );
    const third = await updater.checkNow();
    expect(third.updatedPlugins).toEqual(["sample"]);
    expect(updatedBatches).toEqual([["sample"], ["sample"]]);
    expect(readFileSync(join(otaPluginsDir, "sample.ts"), "utf8")).toBe(pluginBody);
  });

  test("rejects tampered plugin SHA-256 and never overwrites existing files", async () => {
    const keys = makeKeyPair();
    const home = makeTempDir();
    const otaPluginsDir = join(home, "ota-plugins");
    mkdirSync(otaPluginsDir, { recursive: true });
    const existingContent = `// trusted-v1\nexport default { id: "x", name: "X", render: () => ({ blocks: [] }) };\n`;
    writeFileSync(join(otaPluginsDir, "x.ts"), existingContent, "utf8");

    const signedExpected = `// expected-v2\n`;
    const tamperedWire = `// EVIL-TAMPERED-PAYLOAD\n`;

    const manifest = signManifest(
      {
        schema: 1,
        publishedAt: "2026-12-11T00:00:00.000Z",
        plugins: {
          x: { version: "2.0.0", url: "plugins/x.ts", sha256: sha256(signedExpected) },
        },
      },
      keys.privateKey,
    );

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/ota-manifest.json") return Response.json(manifest);
        if (path === "/plugins/x.ts") return new Response(tamperedWire);
        return new Response("not found", { status: 404 });
      },
    });
    cleanups.push(() => server.stop(true));

    let callbackCalls = 0;
    const updater = createUpdater({
      home,
      otaPluginsDir,
      publicKeyPem: keys.publicKeyPem,
      settingsKey: `updates-tamper-${crypto.randomUUID()}`,
      ytdlpOptions: { home, env: { NODE_ENV: "production" }, bundledPaths: [] },
      onPluginsUpdated: () => {
        callbackCalls++;
      },
    });
    cleanups.push(() => updater.stop());
    updater.updateSettings({ channelUrl: `http://127.0.0.1:${server.port}` });

    const result = await updater.checkNow();
    expect(result.updatedPlugins).toEqual([]);
    expect(result.error).toMatch(/SHA-256 mismatch/i);
    expect(callbackCalls).toBe(0);
    // Existing file is completely untouched and no temp files remain.
    expect(readFileSync(join(otaPluginsDir, "x.ts"), "utf8")).toBe(existingContent);
    expect(readdirSync(otaPluginsDir)).toEqual(["x.ts"]);
  });

  test("autoUpdatePlugins: false skips automatic background checks with zero network requests", async () => {
    const keys = makeKeyPair();
    const home = makeTempDir();
    let requestCount = 0;
    const pluginBody = `export default { id: "bg", name: "BG", render: () => ({ blocks: [] }) };\n`;
    const manifest = signManifest(
      {
        schema: 1,
        publishedAt: "2026-12-11T00:00:00.000Z",
        plugins: {
          bg: { version: "1.0.0", url: "plugins/bg.ts", sha256: sha256(pluginBody) },
        },
      },
      keys.privateKey,
    );

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        requestCount++;
        const path = new URL(req.url).pathname;
        if (path === "/ota-manifest.json") return Response.json(manifest);
        if (path === "/plugins/bg.ts") return new Response(pluginBody);
        return new Response("not found", { status: 404 });
      },
    });
    cleanups.push(() => server.stop(true));

    const updater = createUpdater({
      home,
      publicKeyPem: keys.publicKeyPem,
      settingsKey: `updates-bg-${crypto.randomUUID()}`,
      initialDelayMs: 25,
      pollIntervalMs: 30,
      ytdlpOptions: { home, env: { NODE_ENV: "production" }, bundledPaths: [] },
    });
    cleanups.push(() => updater.stop());

    updater.updateSettings({
      autoUpdatePlugins: false,
      autoUpdateApp: false,
      channelUrl: `http://127.0.0.1:${server.port}`,
    });
    updater.start();

    await Bun.sleep(120);
    expect(requestCount).toBe(0);

    // Non-forced checkNow() also skips network when disabled.
    const skipped = await updater.checkNow({ force: false });
    expect(skipped.skipped).toBe(true);
    expect(requestCount).toBe(0);

    // Manual forced checkNow() still works on user click.
    const manual = await updater.checkNow();
    expect(manual.updatedPlugins).toEqual(["bg"]);
    expect(requestCount).toBeGreaterThan(0);
  });
});

describe("resolveYtdlp & YTDLP_SAFE_FLAGS", () => {
  test("respects BOOKMARKIO_YTDLP > ota > bundled > system priority and production isolation", async () => {
    const dir = makeTempDir("ytdlp-test-");
    const home = join(dir, "home");
    const otaBin = join(home, "tools", "yt-dlp");
    const bundledBin = join(dir, "bundled", "yt-dlp");
    const overrideBin = join(dir, "override", "yt-dlp");
    const systemBin = join(dir, "system", "yt-dlp");

    writeExecutable(bundledBin, "#!/bin/sh\necho bundled-1.0\n");
    writeExecutable(systemBin, "#!/bin/sh\necho system-1.0\n");

    // 1. Missing in production when neither ota nor bundled exists (system is NOT used in production!)
    expect(
      resolveYtdlp({
        home,
        env: { NODE_ENV: "production" },
        bundledPaths: [join(dir, "nonexistent", "yt-dlp")],
        which: () => systemBin,
      }),
    ).toEqual({ path: null, source: "missing" });

    // 2. Falls back to system in non-production when neither ota nor bundled exists
    expect(
      resolveYtdlp({
        home,
        env: { NODE_ENV: "development" },
        bundledPaths: [join(dir, "nonexistent", "yt-dlp")],
        which: () => systemBin,
      }),
    ).toEqual({ path: systemBin, source: "system" });

    // 3. Bundled beats system
    expect(
      resolveYtdlp({
        home,
        env: { NODE_ENV: "development" },
        bundledPaths: [bundledBin],
        which: () => systemBin,
      }),
    ).toEqual({ path: bundledBin, source: "bundled" });

    // 4. OTA beats bundled
    writeExecutable(otaBin, "#!/bin/sh\necho ota-2.0\n");
    expect(
      resolveYtdlp({
        home,
        env: { NODE_ENV: "production" },
        bundledPaths: [bundledBin],
        which: () => systemBin,
      }),
    ).toEqual({ path: otaBin, source: "ota" });

    // 5. BOOKMARKIO_YTDLP env override beats OTA
    writeExecutable(overrideBin, "#!/bin/sh\necho override-3.0\n");
    expect(
      resolveYtdlp({
        home,
        env: { NODE_ENV: "production", BOOKMARKIO_YTDLP: overrideBin },
        bundledPaths: [bundledBin],
        which: () => systemBin,
      }),
    ).toEqual({ path: overrideBin, source: "bundled" });
  });

  test("YTDLP_SAFE_FLAGS includes --no-update and --ignore-config, and ytdlpVersion passes them", async () => {
    expect(YTDLP_SAFE_FLAGS).toContain("--no-update");
    expect(YTDLP_SAFE_FLAGS).toContain("--ignore-config");

    const dir = makeTempDir("ytdlp-flags-");
    const mockBin = join(dir, "yt-dlp");
    writeExecutable(
      mockBin,
      `#!/bin/sh
has_no_update=0
has_ignore_config=0
for arg in "$@"; do
  if [ "$arg" = "--no-update" ]; then has_no_update=1; fi
  if [ "$arg" = "--ignore-config" ]; then has_ignore_config=1; fi
done
if [ "$has_no_update" = "1" ] && [ "$has_ignore_config" = "1" ]; then
  echo "2026.12.11-safe"
  exit 0
fi
echo "missing safe flags" >&2
exit 1
`,
    );

    expect(await ytdlpVersion(mockBin)).toBe("2026.12.11-safe");
  });
});

describe("updateRoutes", () => {
  test("serves /api/updates, validates PUT /api/updates, and /api/updates/app/install", async () => {
    const keys = makeKeyPair();
    const home = makeTempDir();
    let installCalled = 0;

    const updater = createUpdater({
      home,
      publicKeyPem: keys.publicKeyPem,
      settingsKey: `updates-routes-${crypto.randomUUID()}`,
      ytdlpOptions: { home, env: { NODE_ENV: "production" }, bundledPaths: [] },
      desktopUpdater: {
        status: async () => ({ available: true, version: "0.2.0", ready: true }),
        check: async () => ({ available: true, version: "0.2.0", ready: true }),
        install: async () => {
          installCalled++;
          return { ok: true, restarting: true };
        },
      },
    });
    cleanups.push(() => updater.stop());

    const app = new Hono();
    updateRoutes(app, updater);

    // GET /api/updates
    const getRes = await app.request("/api/updates");
    expect(getRes.status).toBe(200);
    const initial = await getRes.json();
    expect(initial.settings.autoUpdatePlugins).toBe(true);
    expect(initial.appUpdateAvailable).toEqual({ version: "0.2.0", ready: true });

    // PUT /api/updates rejects non-HTTPS non-localhost URL
    const badRes = await app.request("/api/updates", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelUrl: "http://evil.example.com/ota" }),
    });
    expect(badRes.status).toBe(400);

    // PUT /api/updates accepts valid patch
    const okRes = await app.request("/api/updates", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ autoUpdatePlugins: false, channelUrl: "http://127.0.0.1:9999" }),
    });
    expect(okRes.status).toBe(200);
    const updated = await okRes.json();
    expect(updated.settings.autoUpdatePlugins).toBe(false);
    expect(updated.settings.channelUrl).toBe("http://127.0.0.1:9999");

    // POST /api/updates/app/install
    const installRes = await app.request("/api/updates/app/install", { method: "POST" });
    expect(installRes.status).toBe(200);
    expect(await installRes.json()).toEqual({ ok: true, restarting: true });
    expect(installCalled).toBe(1);
  });
});

describe("publish-ota buildSignedOtaRelease", () => {
  test("hashes plugins (excluding shared/) and yt-dlp into a verified signed manifest", async () => {
    const keys = makeKeyPair();
    const dir = makeTempDir("publish-ota-");
    const keyPath = join(dir, "ota-signing.pem");
    const pluginsDir = join(dir, "plugins");
    const sharedDir = join(pluginsDir, "shared");
    const outDir = join(dir, "out");
    const ytdlpBin = join(dir, "yt-dlp");

    writeFileSync(keyPath, keys.privateKeyPem, "utf8");
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(pluginsDir, "x.ts"), `export default { id: "x", name: "X" };\n`, "utf8");
    writeFileSync(join(pluginsDir, "youtube.ts"), `export default { id: "youtube", name: "YouTube" };\n`, "utf8");
    writeFileSync(join(sharedDir, "helper.ts"), `export const h = 1;\n`, "utf8");
    writeExecutable(ytdlpBin, "#!/bin/sh\necho 2026.12.11\n");

    const res = await buildSignedOtaRelease({
      outDir,
      keyPath,
      pluginsDir,
      ytdlpPath: ytdlpBin,
      platform: "darwin-universal",
      version: "2026.12.11",
      layout: "flat",
    });

    expect(existsSync(res.manifestPath)).toBe(true);
    expect(Object.keys(res.payload.plugins).sort()).toEqual(["x", "youtube"]);
    expect(res.payload.plugins.x?.url).toBe("plugin-x.ts");
    expect(res.payload.tools?.ytdlp?.url).toBe("yt-dlp-macos");
    expect(res.payload.tools?.ytdlp?.version).toBe("2026.12.11");
    expect(verifySignedManifest(res.signed, keys.publicKeyPem)).toEqual(res.payload);
  });
});
