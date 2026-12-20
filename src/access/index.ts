import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Camoufox, launchOptions } from "camoufox-js";
import type { Browser, BrowserContext, ConsoleMessage, Page, Response as PwResponse } from "playwright-core";
import type { Access, CapturedResponse, FailureCapture } from "../contracts.ts";
import { paths } from "../paths.ts";

const HOST_OS = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const MAX_BUFFERED_RESPONSES = 40;
const MAX_BUFFERED_BODY_BYTES = 1024 * 1024;
const MAX_CONSOLE_ERRORS = 30;
const FAILURE_TTL_MS = 24 * 60 * 60 * 1000;
const PROBE_IDLE_MS = 3 * 60 * 1000;

type Identity = { config: Record<string, unknown>; firefox_user_prefs: Record<string, unknown> };

function safeName(kind: string, value: string) {
  // Used in directory names we later delete recursively, so it must not escape its parent folder.
  if (!/^[\w-]+$/.test(value)) throw new Error(`invalid ${kind}: ${value}`);
  return value;
}

const profileDir = (profile: string) => join(paths.profiles, safeName("profile name", profile));
const failureDir = (key: string) => join(paths.captures, `failure-${safeName("capture key", key)}`);
const identityFile = (profile: string) => `${profileDir(profile)}.fingerprint.json`;

/** The device this profile presents, generated on first use and replayed on every launch after. */
async function identity(profile: string): Promise<Identity> {
  const file = Bun.file(identityFile(profile));
  if (await file.exists()) return file.json();
  // Camoufox re-randomizes WebGL, seeds and window position on each launch, so keep its whole
  // generated config (CAMOU_CONFIG_<n> env chunks), not just the BrowserForge fingerprint.
  const generated = await launchOptions({ os: HOST_OS, headless: true });
  const chunks = Object.entries(generated.env as Record<string, string>)
    .filter(([key]) => key.startsWith("CAMOU_CONFIG_"))
    .sort(([a], [b]) => Number(a.split("_").pop()) - Number(b.split("_").pop()));
  const id: Identity = {
    config: JSON.parse(chunks.map(([, value]) => value).join("")),
    firefox_user_prefs: generated.firefoxUserPrefs,
  };
  await Bun.write(file, JSON.stringify(id));
  return id;
}

/** A profile can be open in only one process, so every operation on one profile runs after the previous one. */
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(profile: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(profile) ?? Promise.resolve()).then(fn);
  queues.set(profile, run.catch(() => {}));
  return run;
}

async function open(profile: string, headless: boolean) {
  const user_data_dir = profileDir(profile);
  await mkdir(user_data_dir, { recursive: true });
  // Saved keys win over Camoufox's fresh random ones; i_know_what_im_doing silences its manual-config warnings.
  return Camoufox({ headless, user_data_dir, os: HOST_OS, ...(await identity(profile)), i_know_what_im_doing: true });
}

const browsers = new Set<Promise<Browser | BrowserContext>>();
const active = new Map<string, { context: Promise<BrowserContext>; tabs: Set<Promise<unknown>> }>();

/** Holds the profile until its owner and any tabs sharing the browser are done. */
function session<T>(profile: string, headless: boolean, fn: (context: BrowserContext) => Promise<T>): Promise<T> {
  return exclusive(profile, async () => {
    const context = open(profile, headless);
    browsers.add(context);
    const tabs = new Set<Promise<unknown>>();
    if (headless) active.set(profile, { context, tabs });
    try {
      return await fn(await context);
    } finally {
      if (headless) active.delete(profile);
      browsers.delete(context);
      await Promise.allSettled(tabs);
      // Camoufox quits by itself when its last window closes, so the context may already be gone.
      await context.then((browser) => browser.close()).catch(() => {});
    }
  });
}

const firstPage = async (context: BrowserContext) => context.pages()[0] ?? (await context.newPage());

type BufferedResponse = {
  method: string;
  url: string;
  status: number;
  requestHeaders: Record<string, string>;
  postData?: string;
  contentType: string;
  body: Promise<Buffer | undefined>;
};

const SENSITIVE_HEADERS = new Set(["cookie", "authorization", "proxy-authorization", "x-csrf-token"]);

function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    clean[k] = SENSITIVE_HEADERS.has(k.toLowerCase()) ? "[redacted]" : v;
  }
  return clean;
}

function shouldCaptureResponse(resourceType: string, isNavigation: boolean, url: string, contentType: string, status: number): boolean {
  const ct = contentType.toLowerCase();
  if (resourceType === "document") return isNavigation && ct.includes("html") && status >= 200 && status < 300;
  if (!["fetch", "xhr"].includes(resourceType)) return false;
  if (status >= 400) return true;
  if (ct.includes("json") || ct.includes("multipart") || ct.includes("ndjson") || ct.includes("event-stream")) return true;
  try {
    return new URL(url).pathname.toLowerCase().includes("/graphql");
  } catch {
    return false;
  }
}

function responseExtension(contentType: string): string {
  const ct = contentType.toLowerCase();
  if (ct.includes("json")) return "json";
  if (ct.includes("html")) return "html";
  return "txt";
}

const raceTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

/**
 * Buffers recent fetch/xhr responses and console errors in memory while `fn(page)` runs.
 * On success nothing touches disk; on error (except cancellation/account deletion) it snapshots
 * the live page DOM, screenshot, URL and buffered responses before the page closes.
 */
async function runWithFailureCapture<T>(page: Page, key: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const buffered: BufferedResponse[] = [];
  const consoleErrors: string[] = [];

  const onResponse = (response: PwResponse) => {
    const request = response.request();
    const contentType = response.headers()["content-type"] ?? "";
    const status = response.status();
    if (!shouldCaptureResponse(request.resourceType(), request.isNavigationRequest(), response.url(), contentType, status)) return;
    const entry: BufferedResponse = {
      method: request.method(),
      url: response.url(),
      status,
      requestHeaders: sanitizeHeaders(request.headers()),
      postData: request.postData() ?? undefined,
      contentType,
      body: response.body().then((buf) => (buf.byteLength <= MAX_BUFFERED_BODY_BYTES ? buf : buf.subarray(0, MAX_BUFFERED_BODY_BYTES)), () => undefined),
    };
    buffered.push(entry);
    if (buffered.length > MAX_BUFFERED_RESPONSES) buffered.shift();
  };
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() !== "error") return;
    consoleErrors.push(msg.text().slice(0, 500));
    if (consoleErrors.length > MAX_CONSOLE_ERRORS) consoleErrors.shift();
  };
  const onPageError = (err: Error) => {
    consoleErrors.push(`pageerror: ${err.message}`.slice(0, 500));
    if (consoleErrors.length > MAX_CONSOLE_ERRORS) consoleErrors.shift();
  };

  page.on("response", onResponse);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  try {
    return await fn(page);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== "cancelled" && msg !== "account deleted") {
      await saveFailureSnapshot(page, key, msg, buffered, consoleErrors).catch(() => {});
    }
    throw err;
  } finally {
    page.off("response", onResponse);
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    buffered.length = 0;
  }
}

async function saveFailureSnapshot(
  page: Page,
  key: string,
  error: string,
  buffered: BufferedResponse[],
  consoleErrors: string[],
) {
  const dir = failureDir(key);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const html = join(dir, "page.html");
  const screenshot = join(dir, "page.png");
  const url = page.url();
  const [title, content] = await Promise.all([
    raceTimeout(page.title(), 2000),
    raceTimeout(page.content(), 3000),
    raceTimeout(page.screenshot({ path: screenshot }), 4000),
  ]);
  await Bun.write(html, content ?? "");

  const responses: CapturedResponse[] = [];
  for (let i = 0; i < buffered.length; i++) {
    const entry = buffered[i]!;
    const body = await raceTimeout(entry.body, 500);
    const ext = responseExtension(entry.contentType);
    const file = join(dir, `${i}.${ext}`);
    const bytes = body ? await Bun.write(file, body) : await Bun.write(file, "");
    responses.push({
      method: entry.method,
      url: entry.url,
      status: entry.status,
      contentType: entry.contentType || undefined,
      requestHeaders: entry.requestHeaders,
      postData: entry.postData,
      bytes,
      file,
    });
  }

  const snapshot: FailureCapture = {
    dir,
    url,
    title: title || undefined,
    capturedAt: new Date().toISOString(),
    error,
    html,
    screenshot,
    consoleErrors: consoleErrors.length ? consoleErrors : undefined,
    responses,
  };
  await Bun.write(join(dir, "capture.json"), JSON.stringify(snapshot, null, 2));
}

type ProbeSession = {
  id: string;
  profile?: string;
  page: Page;
  dir: string;
  step: number;
  timer: Timer;
  busy: Promise<unknown>;
  close: () => Promise<void>;
};

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (page: Page, log: (...args: unknown[]) => void) => Promise<unknown>;

async function runProbeStep(
  page: Page,
  dir: string,
  step: number,
  url: string | undefined,
  opts: { waitMs: number; scrolls: number; script?: string },
) {
  await mkdir(dir, { recursive: true });
  const prefix = step === 0 ? "" : `step${step}-`;
  const saved: Promise<CapturedResponse | undefined>[] = [];
  const consoleErrors: string[] = [];
  const onResponse = (response: PwResponse) => {
    const request = response.request();
    const contentType = response.headers()["content-type"] ?? "";
    const status = response.status();
    if (!shouldCaptureResponse(request.resourceType(), request.isNavigationRequest(), response.url(), contentType, status)) return;
    const ext = responseExtension(contentType);
    const file = join(dir, `${prefix}${saved.length}.${ext}`);
    saved.push(
      response.body().then(
        async (body) => ({
          method: request.method(),
          url: response.url(),
          status,
          contentType: contentType || undefined,
          requestHeaders: sanitizeHeaders(request.headers()),
          postData: request.postData() ?? undefined,
          bytes: await Bun.write(file, body),
          file,
        }),
        () => undefined, // body gone (redirect or page navigated away)
      ),
    );
  };
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() === "error" && consoleErrors.length < MAX_CONSOLE_ERRORS) consoleErrors.push(msg.text().slice(0, 500));
  };
  const onPageError = (err: Error) => {
    if (consoleErrors.length < MAX_CONSOLE_ERRORS) consoleErrors.push(`pageerror: ${err.message}`.slice(0, 500));
  };
  page.on("response", onResponse);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);

  try {
    if (url) await page.goto(url, { waitUntil: "domcontentloaded" });
    if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);
    for (let i = 0; i < opts.scrolls; i++) {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(1500);
    }
    const log: string[] = [];
    let result: unknown;
    let error: string | undefined;
    if (opts.script) {
      const logFn = (...args: unknown[]) => {
        log.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      };
      try {
        result = await new AsyncFunction("page", "log", opts.script)(page, logFn);
      } catch (e) {
        error = e instanceof Error ? e.stack ?? e.message : String(e);
      }
    }
    const html = join(dir, `${prefix}page.html`);
    const screenshot = join(dir, `${prefix}page.png`);
    const finalUrl = page.url();
    const title = await raceTimeout(page.title(), 2000);
    await Bun.write(html, await page.content());
    await page.screenshot({ path: screenshot });
    const responses = (await Promise.all(saved)).filter((r) => r !== undefined);
    return {
      dir,
      url: finalUrl,
      title: title || undefined,
      html,
      screenshot,
      ...(consoleErrors.length && { consoleErrors }),
      responses,
      ...(log.length && { log }),
      ...(result !== undefined && { result }),
      ...(error && { error }),
    };
  } finally {
    page.off("response", onResponse);
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
  }
}

export function createAccess(): Access {
  const probeSessions = new Map<string, ProbeSession>();

  /** Releases any idle probe session holding `profile` so syncs, sign-in, or new captures never deadlock. */
  async function closeProbeSessions(profile?: string) {
    const victims = [...probeSessions.values()].filter((s) => profile === undefined || s.profile === profile);
    await Promise.allSettled(victims.map((s) => s.close()));
  }

  const runWithPage = async <T>(
    profile: string | undefined,
    fn: (page: Page) => Promise<T>,
    { separateTab, captureOnError, visible }: Parameters<Access["withPage"]>[2] = {},
  ): Promise<T> => {
    const run = (page: Page) => (captureOnError ? runWithFailureCapture(page, captureOnError, fn) : fn(page));
    if (profile === undefined) {
      const browser = Camoufox({ headless: true, block_webrtc: true, timeout: 8000 });
      browsers.add(browser);
      try {
        const page = await (await browser).newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
        return await run(page);
      } finally {
        browsers.delete(browser);
        await browser.then((b) => b.close()).catch(() => {});
      }
    }
    const running = separateTab && !visible && active.get(profile);
    if (!running) return session(profile, !visible, async (context) => run(await firstPage(context)));
    const tabRun = running.context.then(async (context) => {
      const page = await context.newPage();
      try { return await run(page); }
      finally { await page.close().catch(() => {}); }
    }).finally(() => running.tabs.delete(tabRun));
    running.tabs.add(tabRun);
    return tabRun;
  };

  const withPage: Access["withPage"] = async (profile, fn, opts = {}) => {
    if (profile !== undefined && !opts.separateTab) await closeProbeSessions(profile);
    return runWithPage(profile, fn, opts);
  };

  return {
    withPage,

    signIn: async (profile, url) => {
      await closeProbeSessions(profile);
      return session(profile, false, async (context) => {
        // Closing a window on macOS need not quit the browser, so "done" means every tab and popup is closed.
        const done = new Promise<void>((resolve) => {
          const watch = (page: Page) => page.on("close", () => context.pages().length === 0 && resolve());
          context.pages().forEach(watch);
          context.on("page", watch);
          context.on("close", () => resolve());
        });
        // A failed load stays on screen for the user to retry; it does not end the sign-in.
        (await firstPage(context)).goto(url).catch(() => {});
        await done;
      });
    },

    capture: async (profile, url, { waitMs, scrolls = 0, script, keepOpen, sessionId, close } = {}) => {
      if (sessionId) {
        const existing = probeSessions.get(sessionId);
        if (!existing) throw new Error(`Unknown or expired probe session: ${sessionId}. Start a new browser_probe with url.`);
        const runStep = async () => {
          clearTimeout(existing.timer);
          if (close && !url && !script && !scrolls && !waitMs) {
            await existing.close();
            return {
              dir: existing.dir,
              sessionId,
              closed: true,
              html: join(existing.dir, "page.html"),
              screenshot: join(existing.dir, "page.png"),
              responses: [],
            };
          }
          const step = ++existing.step;
          const res = await runProbeStep(existing.page, existing.dir, step, url, {
            waitMs: waitMs ?? (url ? 5000 : 0),
            scrolls,
            script,
          });
          if (close) {
            await existing.close();
            return { ...res, sessionId, closed: true };
          }
          existing.timer = setTimeout(() => void existing.close(), PROBE_IDLE_MS);
          existing.timer.unref();
          return { ...res, sessionId };
        };
        const next = existing.busy.then(runStep, runStep);
        existing.busy = next.catch(() => {});
        return next;
      }

      if (!url) throw new Error("browser_probe requires url when sessionId is not provided.");
      const dir = join(paths.captures, `${profile ?? "public"}-${Date.now()}`);
      if (!keepOpen) {
        return withPage(profile, (page) => runProbeStep(page, dir, 0, url, { waitMs: waitMs ?? 5000, scrolls, script }));
      }

      if (profile !== undefined) await closeProbeSessions(profile);
      const id = crypto.randomUUID().slice(0, 8);
      const ready = Promise.withResolvers<Page>();
      const done = Promise.withResolvers<void>();
      let closed = false;
      const lifecycle = runWithPage(profile, async (page) => {
        ready.resolve(page);
        await done.promise;
      }).catch((err) => {
        ready.reject(err);
      });

      const page = await ready.promise;
      const closeSession = async () => {
        if (closed) return;
        closed = true;
        clearTimeout(entry.timer);
        probeSessions.delete(id);
        done.resolve();
        await lifecycle;
      };
      const entry: ProbeSession = {
        id,
        profile,
        page,
        dir,
        step: 0,
        timer: setTimeout(() => void closeSession(), PROBE_IDLE_MS),
        busy: Promise.resolve(),
        close: closeSession,
      };
      entry.timer.unref();
      probeSessions.set(id, entry);

      try {
        const res = await runProbeStep(page, dir, 0, url, { waitMs: waitMs ?? 5000, scrolls, script });
        if (close) {
          await closeSession();
          return { ...res, sessionId: id, closed: true };
        }
        return { ...res, sessionId: id };
      } catch (err) {
        await closeSession();
        throw err;
      }
    },

    async lastFailure(key) {
      const dir = failureDir(key);
      const file = Bun.file(join(dir, "capture.json"));
      if (!(await file.exists())) return undefined;
      try {
        const snapshot = (await file.json()) as FailureCapture;
        const age = Date.now() - Date.parse(snapshot.capturedAt);
        if (!Number.isFinite(age) || age > FAILURE_TTL_MS) {
          await rm(dir, { recursive: true, force: true });
          return undefined;
        }
        return snapshot;
      } catch {
        await rm(dir, { recursive: true, force: true });
        return undefined;
      }
    },

    async clearFailure(key) {
      await rm(failureDir(key), { recursive: true, force: true });
    },

    deleteProfile: async (profile) => {
      await closeProbeSessions(profile);
      return exclusive(profile, async () => {
        await rm(profileDir(profile), { recursive: true, force: true });
        await rm(identityFile(profile), { force: true });
        // Captures hold signed-in responses; "<profile>-<timestamp>" so that deleting "x" leaves "x-2" alone.
        const captures = new RegExp(`^${profile}-\\d+$`);
        for (const dir of await readdir(paths.captures).catch(() => []))
          if (captures.test(dir)) await rm(join(paths.captures, dir), { recursive: true });
      });
    },

    close: async () => {
      await closeProbeSessions();
      await Promise.allSettled([...browsers].map((context) => context.then((browser) => browser.close())));
    },
  };
}
