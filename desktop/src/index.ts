import Electrobun, { ApplicationMenu, BrowserWindow, Screen, Updater, Utils } from "electrobun/main";
import { dlopen } from "bun:ffi";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { HOME, PORT } from "../../src/paths";
import { setupWindow } from "./appkit";

const origin = `http://127.0.0.1:${PORT}`;
const log = join(HOME, "server.log");

// Loopback bridge so the Bookmarkio server & Settings UI can inspect and trigger Electrobun's differential updater.
const updaterToken = randomBytes(24).toString("base64url");
let appVersion = "0.1.0";
let updaterChecking = false;
let updaterError: string | null = null;
void Updater.localInfo.version().then((v) => { if (v) appVersion = v; }).catch(() => {});

function appUpdaterStatus() {
  const info = Updater.updateInfo();
  return {
    available: info.updateAvailable,
    version: info.version || undefined,
    currentVersion: appVersion,
    ready: info.updateReady,
    downloading: updaterChecking,
    error: updaterError ?? (info.error || undefined),
  };
}

async function runAppUpdateCheck(autoDownload: boolean) {
  updaterChecking = true;
  updaterError = null;
  try {
    const info = await Updater.checkForUpdate();
    if (info.error) updaterError = info.error;
    if (info.updateAvailable && !info.updateReady && autoDownload) {
      void Updater.downloadUpdate().catch((e) => {
        updaterError = e instanceof Error ? e.message : String(e);
      });
    }
  } catch (e) {
    updaterError = e instanceof Error ? e.message : String(e);
  } finally {
    updaterChecking = false;
  }
  return appUpdaterStatus();
}

const updaterBridge = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== `Bearer ${updaterToken}`) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/status") {
      return Response.json(appUpdaterStatus());
    }
    if (req.method === "POST" && url.pathname === "/check") {
      const body = await req.json().catch(() => ({})) as { autoDownload?: boolean };
      return Response.json(await runAppUpdateCheck(body.autoDownload !== false));
    }
    if (req.method === "POST" && url.pathname === "/install") {
      try {
        const info = Updater.updateInfo();
        if (!info.updateAvailable) return Response.json({ ok: false, error: "No update available" }, { status: 409 });
        if (!info.updateReady) await Updater.downloadUpdate();
        setTimeout(() => { void Updater.applyUpdate(); }, 100);
        return Response.json({ ok: true, restarting: true });
      } catch (e) {
        return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
      }
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  },
});

async function healthy() {
  try {
    return (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

// The app carries its own copy of the server (electrobun.config.ts copy) and runs it on its own Bun, from that folder so its bunfig.toml applies.
function startServer() {
  mkdirSync(HOME, { recursive: true });
  const out = openSync(log, "a");
  // An app opened from Finder gets launchd's bare PATH, without where yt-dlp and Homebrew tools live.
  const PATH = [process.env.PATH, join(homedir(), ".local/bin"), "/opt/homebrew/bin"].join(":");
  return spawn(process.execPath, ["src/main.ts"], {
    cwd: join(import.meta.dir, "../server"),
    env: {
      ...process.env,
      PATH,
      NODE_ENV: "production",
      BOOKMARKIO_APP_VERSION: appVersion,
      BOOKMARKIO_DESKTOP_UPDATER_URL: updaterBridge.url.origin,
      BOOKMARKIO_DESKTOP_UPDATER_TOKEN: updaterToken,
    },
    stdio: ["ignore", out, out],
  });
}

async function started() {
  for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(250)) {
    if (await healthy()) return true;
  }
  return false;
}

function failurePage() {
  const tail = readFileSync(log, "utf8").split("\n").slice(-40).join("\n");
  return `<meta name="color-scheme" content="light dark"><h3>The Bookmarkio server did not start on ${origin}</h3><p>${log}</p><pre>${Bun.escapeHTML(tail)}</pre>`;
}

// A server already on the port (say, one run from the repo) is used as is; the app stops only the one it started.
const server = (await healthy()) ? undefined : startServer();
const page = !server || (await started()) ? { url: `${origin}/` } : { html: failurePage() };

// The page stays sandboxed (no RPC into Bun), so a drag region can only post a message; Bun moves the window.
const dragRegions = `
addEventListener("mousedown", (e) => {
  if (e.button || !e.target.closest("[data-drag-region]") || e.target.closest("button, a, input, textarea, select, label, [role=button]")) return;
  __electrobunSendToHost(e.detail === 2 ? "zoom" : "drag");
});
addEventListener("mouseup", () => __electrobunSendToHost("stop"));
// The page leaves room for the traffic lights; <html> does not exist yet when this runs.
addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.desktop = ""));`;

function openWindow() {
  const { workArea } = Screen.getPrimaryDisplay();
  const window = new BrowserWindow({
    title: "Bookmarkio",
    activate: process.env.BOOKMARKEST_BACKGROUND !== "1",
    frame: { width: Math.min(1440, workArea.width), height: Math.min(900, workArea.height) },
    titleBarStyle: "hiddenInset",
    sandbox: true,
    preload: dragRegions,
    ...page,
  });
  setupWindow(window.ptr!, "bookmarkest", 900, 600);
  return window;
}

let win = openWindow();
// Closing the window leaves the app and its server running (exitOnLastWindowClosed: false); the Dock icon brings it back.
Electrobun.events.on("reopen", () => {
  if (!BrowserWindow.getById(win.id)) win = openWindow();
});

// Quitting waits for the server to close its browsers and exit.
Electrobun.events.on("before-quit", (e: { response?: { allow: boolean } }) => {
  updaterBridge.stop(true);
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  e.response = { allow: false };
  server.once("exit", () => Utils.quit());
  server.kill();
});

// Quiet background app update check: respects the user's autoUpdateApp preference in Settings.
async function backgroundAppUpdate() {
  try {
    const res = await fetch(`${origin}/api/updates`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return;
    const data = await res.json() as { settings?: { autoUpdateApp?: boolean } };
    if (data.settings?.autoUpdateApp === false) return;
    await runAppUpdateCheck(true);
  } catch { /* ignore when offline or server not ready */ }
}
setTimeout(() => { void backgroundAppUpdate(); }, 30_000).unref();
setInterval(() => { void backgroundAppUpdate(); }, 6 * 60 * 60_000).unref();

// The same native calls Electrobun's own (unsandboxed-only) drag-region preload makes.
const { symbols: native } = dlopen(join(dirname(process.execPath), "libNativeWrapper.dylib"), {
  startWindowMove: { args: ["ptr"], returns: "void" },
  stopWindowMove: { args: [], returns: "void" },
});

Electrobun.events.on("host-message", (e: { data: { detail: unknown } }) => {
  const message = e.data.detail;
  if (message === "drag") native.startWindowMove(win.ptr);
  if (message === "stop") native.stopWindowMove();
  if (message === "zoom") win.isMaximized() ? win.unmaximize() : win.maximize();
});

Electrobun.events.on("new-window-open", (e: { data: { detail: string | { url: string } } }) => {
  const { detail } = e.data;
  const url = typeof detail === "string" ? detail : detail.url;
  if (/^https?:\/\//.test(url)) Utils.openExternal(url);
});

ApplicationMenu.setApplicationMenu([
  { submenu: [{ role: "about" }, { type: "divider" }, { role: "hide" }, { role: "hideOthers" }, { role: "showAll" }, { type: "divider" }, { role: "quit" }] },
  { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "divider" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "selectAll" }] },
  { label: "View", submenu: [{ label: "Reload", action: "reload", accelerator: "r" }, { role: "toggleFullScreen" }] },
  { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "divider" }, { role: "close" }] },
]);
ApplicationMenu.on("application-menu-clicked", (e) => {
  if ((e as { data: { action: string } }).data.action === "reload") win.webview.executeJavascript("location.reload()");
});
