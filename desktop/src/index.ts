import Electrobun, { BrowserWindow, Utils } from "electrobun/main";
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME, PORT } from "../../src/paths";

declare const REPO_ROOT: string; // electrobun.config.ts define

const origin = `http://127.0.0.1:${PORT}`;
const log = join(HOME, "server.log");

async function healthy() {
  try {
    return (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function startServer() {
  // shortcut: dev-mode shell that runs the server from this repo checkout; a distributable app would need to bundle its own server.
  mkdirSync(HOME, { recursive: true });
  const out = openSync(log, "a");
  // detached + unref so the server keeps syncing and serving MCP after the window closes
  spawn("bun", [join(REPO_ROOT, "src/main.ts")], { cwd: REPO_ROOT, detached: true, stdio: ["ignore", out, out] }).unref();
  for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(250)) {
    if (await healthy()) return true;
  }
  return false;
}

function failurePage() {
  const tail = readFileSync(log, "utf8").split("\n").slice(-40).join("\n");
  return `<meta name="color-scheme" content="light dark"><h3>The bookmarkest server did not start on ${origin}</h3><p>${log}</p><pre>${Bun.escapeHTML(tail)}</pre>`;
}

const page = (await healthy()) || (await startServer()) ? { url: `${origin}/` } : { html: failurePage() };

Electrobun.events.on("new-window-open", (e: { data: { detail: string | { url: string } } }) => {
  const { detail } = e.data;
  const url = typeof detail === "string" ? detail : detail.url;
  if (/^https?:\/\//.test(url)) Utils.openExternal(url);
});

new BrowserWindow({ title: "bookmarkest", frame: { width: 1280, height: 860 }, sandbox: true, ...page });
