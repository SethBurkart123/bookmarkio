// A database of 3,000 rows (2,000 saved posts from the library and 1,000 child pages), opened in a real browser: the page must
// show its first rows quickly, and every view must draw without building a node for every row, so it stays quick to open and
// to scroll however big the database grows. Before views drew only what is on screen, this page never showed a row.
// Runs in Camoufox, as the app's own browser does, or in Chromium when CHROMIUM_PATH names one.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright-core";
import { createAccess } from "../../src/access/index.ts";
import { store } from "../../src/store.ts";
import { BIG_COLLECTION, bigBookmarks, bigDatabase } from "../fixtures/big-database.ts";

setDefaultTimeout(600_000);

const BOOKMARKS = 2000;
const PAGES = 1000;
// Generous for a development build on a slow machine; the version that drew every row took minutes or never finished.
const FIRST_ROW_MS = 20_000;
const SWITCH_MS = 15_000;
const MAX_NODES = 20_000; // the board drew 170,000 and the list 190,000 before

const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
let server: ReturnType<typeof Bun.spawn> | undefined;
let id = "";

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
};

beforeAll(async () => {
  for (const b of bigBookmarks(BOOKMARKS)) store.saveBookmark(b, { account: b.accountId, plugin: b.plugin, collection: BIG_COLLECTION });
  server = Bun.spawn(["bun", "src/main.ts"], { env: { ...process.env, BOOKMARKEST_PORT: String(port), NODE_ENV: "development" }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${base}/api/pages`).then((r) => r.ok, () => false)) break;
    await Bun.sleep(500);
  }
  const made = await call("POST", "/api/pages", { kind: "database", title: "Big", database: bigDatabase(BOOKMARKS, []) });
  const pages: string[] = [];
  for (let i = 0; i < PAGES; i += 50) {
    const batch = await Promise.all(Array.from({ length: Math.min(50, PAGES - i) }, (_, k) => call("POST", "/api/pages", { parentId: made.id, title: `Page row ${i + k}` })));
    pages.push(...batch.map((p: { id: string }) => p.id));
  }
  const read = await call("GET", `/api/pages/${made.id}`);
  await call("PATCH", `/api/pages/${made.id}`, { database: bigDatabase(BOOKMARKS, pages), databaseRevision: read.databaseRevision });
  id = made.id;
});
afterAll(() => server?.kill());

async function withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const path = process.env.CHROMIUM_PATH;
  if (!path) return createAccess().withPage(undefined, fn);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: path, args: ["--no-sandbox"] });
  try {
    return await fn(await browser.newPage({ viewport: { width: 1440, height: 900 } }));
  } finally {
    await browser.close();
  }
}

test("a database of thousands of rows opens quickly and no view draws every row", async () => {
  const report = await withPage(async (page) => {
    await page.addInitScript(() => localStorage.setItem("bookmarkest:welcomed", "1"));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const started = Date.now();
    await page.goto(`${base}/?page=${id}`);
    await page.waitForSelector("[data-database] [data-row-id]", { timeout: FIRST_ROW_MS * 3 });
    const firstRow = Date.now() - started;
    const views: Record<string, { ms: number; nodes: number }> = {};
    for (const name of ["Table", "Board", "Gallery", "List", "Chart", "Timeline"]) {
      const t = Date.now();
      await page.locator("[data-database] button", { hasText: new RegExp(`^${name}$`) }).first().click({ timeout: SWITCH_MS * 3 });
      // Drawn once a row (or the chart) shows and the page answers again.
      await page.waitForSelector(name === "Chart" ? "[data-database] svg" : "[data-database] [data-row-id], [data-database] [data-card]", { timeout: SWITCH_MS * 3 });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      views[name] = { ms: Date.now() - t, nodes: await page.evaluate(() => document.querySelectorAll("[data-database] *").length) };
    }
    return { firstRow, views, errors };
  });
  console.log(JSON.stringify({ firstRowMs: report.firstRow, views: report.views }));
  expect(report.errors).toEqual([]);
  expect(report.firstRow).toBeLessThan(FIRST_ROW_MS);
  for (const [view, { ms, nodes }] of Object.entries(report.views)) {
    expect({ view, slow: ms > SWITCH_MS ? ms : 0 }).toEqual({ view, slow: 0 });
    expect({ view, tooMany: nodes > MAX_NODES ? nodes : 0 }).toEqual({ view, tooMany: 0 });
  }
});
