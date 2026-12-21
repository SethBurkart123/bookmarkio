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

test("the timeline zooms around the pointer with a pinch or a modifier and scroll, and with its keys, and never zooms the page", async () => {
  const report = await withPage(async (page) => {
    await page.addInitScript(() => localStorage.setItem("bookmarkest:welcomed", "1"));
    await page.goto(`${base}/?page=${id}`);
    await page.waitForSelector("[data-database]");
    await page.locator("[data-database] button", { hasText: /^Timeline/ }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(800);
    // Where today's line sits in the scrolling box, and how wide a day is (today's date on the scale is a day wide).
    const read = () =>
      page.evaluate(() => {
        const box = [...document.querySelectorAll<HTMLElement>("[data-database] .overflow-x-auto")].find((e) => e.scrollWidth > e.clientWidth)!;
        const today = box.querySelector(".bg-brand.w-px")!.getBoundingClientRect().left - box.getBoundingClientRect().left;
        const day = box.querySelector(".rounded-full.bg-brand")!.getBoundingClientRect().width;
        return { today: Math.round(today), width: day, half: box.clientWidth / 2 };
      });
    const wheel = (deltaY: number, at: number, modifier: "ctrlKey" | "metaKey" | "altKey") =>
      page.evaluate(
        ([deltaY, at, modifier]) => {
          const box = [...document.querySelectorAll<HTMLElement>("[data-database] .overflow-x-auto")].find((e) => e.scrollWidth > e.clientWidth)!;
          const b = box.getBoundingClientRect();
          return box.dispatchEvent(new WheelEvent("wheel", { deltaY: deltaY as number, clientX: b.left + (at as number), clientY: b.top + 80, [modifier as string]: true, bubbles: true, cancelable: true }));
        },
        [deltaY, at, modifier] as const,
      );
    const start = await read();
    const notPrevented: string[] = [];
    for (let i = 0; i < 10; i++) if (await wheel(-6, start.today, "ctrlKey")) notPrevented.push("pinch");
    await page.waitForTimeout(300);
    const pinched = await read();
    if (await wheel(120, start.today, "metaKey")) notPrevented.push("⌘ scroll");
    if (await wheel(120, start.today, "altKey")) notPrevented.push("⌥ scroll");
    await page.waitForTimeout(300);
    const scrolled = await read();
    await page.mouse.move(10, 10);
    await page.keyboard.press("0");
    await page.waitForTimeout(400);
    const reset = await read();
    await page.keyboard.press("=");
    await page.waitForTimeout(400);
    const zoomedIn = await read();
    return { start, pinched, scrolled, reset, zoomedIn, notPrevented };
  });
  const { start, pinched, scrolled, reset, zoomedIn, notPrevented } = report;
  expect(notPrevented).toEqual([]); // the page itself would have zoomed
  expect(pinched.width).toBeGreaterThan(start.width * 1.4);
  expect(Math.abs(pinched.today - start.today)).toBeLessThanOrEqual(2); // the day under the pointer stays put
  expect(scrolled.width).toBeLessThan(pinched.width);
  expect(Math.abs(scrolled.today - start.today)).toBeLessThanOrEqual(2);
  expect(reset.width).toBeCloseTo(start.width, 1); // back to the view's own scale
  expect(zoomedIn.width).toBeCloseTo(reset.width * 1.5, 1);
  // The keys zoom around the middle of the box.
  expect(Math.abs((zoomedIn.today - zoomedIn.half) / (reset.today - reset.half) - 1.5)).toBeLessThan(0.05);
});
