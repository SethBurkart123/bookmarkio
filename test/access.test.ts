import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { createAccess } from "../src/access/index.ts";
import { paths } from "../src/paths.ts";

const DATA = { items: [{ id: 1, text: "saved post" }] };
const server = Bun.serve({
  port: 0,
  routes: {
    "/": new Response(`<p>fixture</p><script>fetch("/api/saved").then((r) => r.json())</script>`, {
      headers: { "content-type": "text/html" },
    }),
    "/api/saved": Response.json(DATA),
  },
});
afterAll(() => server.stop());

setDefaultTimeout(30_000); // each test launches real Camoufox (~1.5s per launch)
const access = createAccess();

test("profile persists cookies between launches", async () => {
  await access.withPage("persist", async (page) => {
    await page.goto(server.url.href);
    await page.evaluate(() => (document.cookie = "session=abc; max-age=3600"));
  });
  const cookie = await access.withPage("persist", async (page) => {
    await page.goto(server.url.href);
    return page.evaluate(() => document.cookie);
  });
  expect(cookie).toContain("session=abc");
});

test("same device on every launch, matching the host OS", async () => {
  const probe = (page: Page) =>
    page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl")!;
      const ext = gl.getExtension("WEBGL_debug_renderer_info")!;
      return {
        ua: navigator.userAgent,
        webdriver: navigator.webdriver,
        screen: `${screen.width}x${screen.height}`,
        renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
      };
    });
  const first = await access.withPage("device", probe);
  const second = await access.withPage("device", probe);
  expect(second).toEqual(first);
  expect(first.webdriver).toBe(false);
  expect(first.ua).toContain({ darwin: "Macintosh", win32: "Windows", linux: "Linux" }[process.platform as string]!);
});

test("accounts in one profile share one session and run serially; other profiles run concurrently, apart", async () => {
  const spans: Record<string, [number, number]> = {};
  /** One account signing in: sets its own cookie, holds the browser, then reports every cookie the profile has. */
  const account = (key: string) => async (page: Page) => {
    const start = performance.now();
    await page.goto(server.url.href);
    await page.evaluate((key) => (document.cookie = `${key}=signed-in; max-age=3600`), key);
    await Bun.sleep(2000); // longer than launch-time jitter, so concurrent profiles must overlap
    spans[key] = [start, performance.now()];
    return page.evaluate(() => document.cookie);
  };
  const [, a2, b] = await Promise.all([
    access.withPage("shared", account("a1")),
    access.withPage("shared", account("a2")),
    access.withPage("apart", account("b")),
  ]);
  expect(a2).toContain("a1=signed-in"); // a2's sign-in kept a1's session
  expect(a2).toContain("a2=signed-in");
  expect(b).toBe("b=signed-in");
  const overlap = (x: [number, number], y: [number, number]) => x[0] < y[1] && y[0] < x[1];
  expect(overlap(spans.a1!, spans.a2!)).toBe(false);
  expect(overlap(spans.a1!, spans.b!) || overlap(spans.a2!, spans.b!)).toBe(true);
});

test("capture saves JSON responses, DOM and screenshot", async () => {
  const capture = await access.capture("capture", server.url.href, { waitMs: 1000, scrolls: 1 });
  const response = capture.responses.find((r) => r.url.endsWith("/api/saved"))!;
  expect(response).toMatchObject({ method: "GET", status: 200 });
  expect(await Bun.file(response.file).json()).toEqual(DATA);
  expect(response.bytes).toBe(JSON.stringify(DATA).length);
  expect(existsSync(capture.html) && existsSync(capture.screenshot)).toBe(true);
  expect(await Bun.file(capture.html).text()).toContain("fixture");
});

test("a throwing fn rejects with its error and leaves no browser behind", async () => {
  const boom = new Error("boom");
  await expect(access.withPage("throws", () => Promise.reject(boom))).rejects.toBe(boom);
  expect(Bun.spawnSync(["pgrep", "-f", join(paths.profiles, "throws")]).exitCode).toBe(1);
});

test("deleteProfile removes the profile and its fingerprint", async () => {
  await access.deleteProfile("persist");
  const cookie = await access.withPage("persist", async (page) => {
    await page.goto(server.url.href);
    return page.evaluate(() => document.cookie);
  });
  expect(cookie).toBe("");
  await expect(access.deleteProfile("../escape")).rejects.toThrow("invalid profile name");
});
