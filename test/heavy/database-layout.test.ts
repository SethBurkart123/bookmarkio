// Every database view, opened in a real browser over content meant to break it (test/fixtures/hostile-database.ts): nothing may
// stick out of its card, cell or bar, the page may not scroll sideways, and the timeline must draw even with a date in year 9999.
// Runs in Camoufox, as the app's own browser does, or in Chromium when CHROMIUM_PATH names one.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright-core";
import { createAccess } from "../../src/access/index.ts";
import { store } from "../../src/store.ts";
import { HOSTILE_BOOKMARKS, HOSTILE_TITLES, hostileDatabase } from "../fixtures/hostile-database.ts";

setDefaultTimeout(180_000);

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
  for (const b of HOSTILE_BOOKMARKS) store.saveBookmark(b, { account: b.accountId, plugin: b.plugin, collection: "Added" });
  // The app itself, on the same home as this process, so it sees the bookmarks saved above.
  server = Bun.spawn(["bun", "src/main.ts"], { env: { ...process.env, BOOKMARKEST_PORT: String(port), NODE_ENV: "development" }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${base}/api/pages`).then((r) => r.ok, () => false)) break;
    await Bun.sleep(500);
  }
  const made = await call("POST", "/api/pages", { kind: "database", title: "Stress", database: hostileDatabase([]) });
  const pages: string[] = [];
  for (const title of HOSTILE_TITLES) pages.push((await call("POST", "/api/pages", { parentId: made.id, title, markdown: title })).id);
  const read = await call("GET", `/api/pages/${made.id}`);
  await call("PATCH", `/api/pages/${made.id}`, { database: hostileDatabase(pages), databaseRevision: read.databaseRevision });
  id = made.id;
});
afterAll(() => server?.kill());

async function withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const path = process.env.CHROMIUM_PATH;
  if (!path) return createAccess().withPage(undefined, fn);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: path, args: ["--no-sandbox"] });
  try {
    return await fn(await browser.newPage({ viewport: { width: 1280, height: 800 } }));
  } finally {
    await browser.close();
  }
}

/** What sticks out of the card, cell or bar holding it, unless something between them clips it; and any sideways page scroll. */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const db = document.querySelector("[data-database]");
    if (!db) return ["no database on the page"];
    for (const holder of db.querySelectorAll("[data-card], td, th")) {
      const box = holder.getBoundingClientRect();
      if (!box.width) continue;
      for (const el of holder.querySelectorAll("*")) {
        if (el.classList.contains("cursor-ew-resize")) continue; // a bar's resize handles sit just past its ends
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height || (b.right <= box.right + 2 && b.left >= box.left - 2)) continue;
        let clipped = false;
        for (let a = el.parentElement; a && a !== holder.parentElement; a = a.parentElement) {
          const style = getComputedStyle(a);
          if (["hidden", "clip"].includes(style.overflowX)) {
            const ab = a.getBoundingClientRect();
            if (ab.right <= box.right + 2 && ab.left >= box.left - 2) clipped = true;
          }
        }
        if (!clipped) {
          found.push(`${holder.getAttribute("data-row-id") ?? holder.tagName}: "${(el.textContent ?? "").slice(0, 30)}" sticks out`);
          break;
        }
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) found.push(`the page scrolls sideways by ${document.documentElement.scrollWidth - innerWidth}px`);
    return found;
  });

test("every view keeps long, odd and empty content inside its cards, cells and bars", async () => {
  const report = await withPage(async (page) => {
    await page.addInitScript(() => localStorage.setItem("bookmarkest:welcomed", "1"));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${base}/?page=${id}`);
    await page.waitForSelector("[data-database]");
    const out: Record<string, string[]> = {};
    for (const name of ["Table", "Board", "Gallery", "List", "Chart", "Pie", "Timeline"]) {
      const started = Date.now();
      await page.locator("[data-database] button", { hasText: new RegExp(`^${name}`) }).first().click({ timeout: 10_000 });
      await page.waitForTimeout(1000);
      out[name] = await overflow(page);
      if (Date.now() - started > 8000) out[name]!.push(`took ${Date.now() - started}ms to draw`);
    }
    return { out, errors };
  });
  expect(report.errors).toEqual([]);
  for (const [view, problems] of Object.entries(report.out)) expect({ view, problems }).toEqual({ view, problems: [] });
});
