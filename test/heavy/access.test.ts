import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { createAccess } from "../../src/access/index.ts";
import { paths } from "../../src/paths.ts";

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
  const sharedReady = Promise.withResolvers<void>();
  const apartReady = Promise.withResolvers<void>();
  let firstSharedFinished = false;
  /** One account signing in: sets its own cookie, holds the browser, then reports every cookie the profile has. */
  const account = (key: string) => async (page: Page) => {
    if (key === "a2") expect(firstSharedFinished).toBe(true);
    await page.goto(server.url.href);
    await page.evaluate((key) => (document.cookie = `${key}=signed-in; max-age=3600`), key);
    if (key === "a1") {
      sharedReady.resolve();
      await apartReady.promise;
    } else if (key === "b") {
      apartReady.resolve();
      await sharedReady.promise;
    }
    const cookies = await page.evaluate(() => document.cookie);
    if (key === "a1") firstSharedFinished = true;
    return cookies;
  };
  const [, a2, b] = await Promise.all([
    access.withPage("shared", account("a1")),
    access.withPage("shared", account("a2")),
    access.withPage("apart", account("b")),
  ]);
  expect(a2).toContain("a1=signed-in"); // a2's sign-in kept a1's session
  expect(a2).toContain("a2=signed-in");
  expect(b).toBe("b=signed-in");
});

test("capture saves JSON responses, DOM, screenshot, and runs optional probe script", async () => {
  const capture = await access.capture("capture", server.url.href, {
    waitMs: 1000,
    scrolls: 1,
    script: `const txt = await page.locator("p").textContent(); log("saw", txt); return { txt };`,
  });
  const response = capture.responses.find((r) => r.url.endsWith("/api/saved"))!;
  expect(response).toMatchObject({ method: "GET", status: 200 });
  expect(await Bun.file(response.file).json()).toEqual(DATA);
  expect(response.bytes).toBe(JSON.stringify(DATA).length);
  expect(existsSync(capture.html) && existsSync(capture.screenshot)).toBe(true);
  expect(await Bun.file(capture.html).text()).toContain("fixture");
  expect(capture.log).toEqual(["saw fixture"]);
  expect(capture.result).toEqual({ txt: "fixture" });
});

test("capture with keepOpen keeps the same live tab across follow-up sessionId calls and closes cleanly", async () => {
  const step1 = await access.capture("probe-live", server.url.href, {
    waitMs: 300,
    keepOpen: true,
    script: `await page.evaluate(() => { window.__probeCount = 1; }); return "opened";`,
  });
  expect(step1.sessionId).toBeTruthy();
  expect(step1.result).toBe("opened");

  const step2 = await access.capture(undefined, undefined, {
    sessionId: step1.sessionId,
    script: `const next = await page.evaluate(() => ++window.__probeCount); log("count", next); return next;`,
  });
  expect(step2.sessionId).toBe(step1.sessionId);
  expect(step2.result).toBe(2);
  expect(step2.log).toEqual(["count 2"]);
  expect(step2.closed).toBeUndefined();

  const step3 = await access.capture(undefined, undefined, { sessionId: step1.sessionId, close: true });
  expect(step3.closed).toBe(true);
  await expect(access.capture(undefined, undefined, { sessionId: step1.sessionId })).rejects.toThrow("Unknown or expired probe session");
});

test("a throwing fn rejects with its error and leaves no browser behind", async () => {
  const boom = new Error("boom");
  await expect(access.withPage("throws", () => Promise.reject(boom))).rejects.toBe(boom);
  expect(Bun.spawnSync(["pgrep", "-f", join(paths.profiles, "throws")]).exitCode).toBe(1);
});

test("captureOnError snapshots browser state and buffered JSON responses on throw, nothing on success", async () => {
  await access.withPage("failcap-ok", async (page) => {
    await page.goto(server.url.href);
    await page.waitForTimeout(300);
  }, { captureOnError: "ok-acct" });
  expect(await access.lastFailure!("ok-acct")).toBeUndefined();

  await expect(access.withPage("failcap-err", async (page) => {
    await page.goto(server.url.href);
    await page.waitForTimeout(400);
    await page.evaluate(() => console.error("timeline missing"));
    throw new Error("no timeline response for page 1");
  }, { captureOnError: "broken-acct" })).rejects.toThrow("no timeline response for page 1");

  const snap = await access.lastFailure!("broken-acct");
  expect(snap).toBeDefined();
  expect(snap!.url).toBe(server.url.href);
  expect(snap!.error).toBe("no timeline response for page 1");
  expect(snap!.consoleErrors).toContain("timeline missing");
  expect(existsSync(snap!.html) && existsSync(snap!.screenshot)).toBe(true);
  expect(await Bun.file(snap!.html).text()).toContain("fixture");
  const resp = snap!.responses.find((r) => r.url.endsWith("/api/saved"));
  expect(resp).toMatchObject({ method: "GET", status: 200 });
  expect(await Bun.file(resp!.file).json()).toEqual(DATA);

  await access.clearFailure!("broken-acct");
  expect(await access.lastFailure!("broken-acct")).toBeUndefined();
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
