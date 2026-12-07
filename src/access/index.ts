import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Camoufox, launchOptions } from "camoufox-js";
import type { Browser, BrowserContext, Page } from "playwright-core";
import type { Access, CapturedResponse } from "../contracts.ts";
import { paths } from "../paths.ts";

const HOST_OS = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

type Identity = { config: Record<string, unknown>; firefox_user_prefs: Record<string, unknown> };

function profileDir(profile: string) {
  // The name is a directory we later delete recursively, so it must not escape paths.profiles.
  if (!/^[\w-]+$/.test(profile)) throw new Error(`invalid profile name: ${profile}`);
  return join(paths.profiles, profile);
}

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

export function createAccess(): Access {
  const withPage: Access["withPage"] = async (profile, fn, { separateTab } = {}) => {
    if (profile === undefined) {
      const browser = Camoufox({ headless: true, block_webrtc: true, timeout: 8000 });
      browsers.add(browser);
      try {
        const page = await (await browser).newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
        return await fn(page);
      } finally {
        browsers.delete(browser);
        await browser.then(b => b.close()).catch(() => {});
      }
    }
    const running = separateTab && active.get(profile);
    if (!running) return session(profile, true, async (context) => fn(await firstPage(context)));
    const run = running.context.then(async (context) => {
      const page = await context.newPage();
      try { return await fn(page); }
      finally { await page.close().catch(() => {}); }
    }).finally(() => running.tabs.delete(run));
    running.tabs.add(run);
    return run;
  };

  return {
    withPage,

    signIn: (profile, url) =>
      session(profile, false, async (context) => {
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
      }),

    capture: (profile, url, { waitMs = 5000, scrolls = 0 } = {}) =>
      withPage(profile, async (page) => {
        const dir = join(paths.captures, `${profile}-${Date.now()}`);
        await mkdir(dir, { recursive: true });
        const saved: Promise<CapturedResponse | undefined>[] = [];
        page.on("response", (response) => {
          const request = response.request();
          if (!["fetch", "xhr"].includes(request.resourceType())) return;
          if (!response.headers()["content-type"]?.includes("json")) return;
          const file = join(dir, `${saved.length}.json`);
          saved.push(
            response.body().then(
              async (body) => ({
                method: request.method(),
                url: response.url(),
                status: response.status(),
                requestHeaders: request.headers(),
                postData: request.postData() ?? undefined,
                bytes: await Bun.write(file, body),
                file,
              }),
              () => undefined, // body gone (redirect or page navigated away)
            ),
          );
        });

        await page.goto(url);
        await page.waitForTimeout(waitMs);
        for (let i = 0; i < scrolls; i++) {
          await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await page.waitForTimeout(1500);
        }
        const html = join(dir, "page.html");
        const screenshot = join(dir, "page.png");
        await Bun.write(html, await page.content());
        await page.screenshot({ path: screenshot });
        const responses = (await Promise.all(saved)).filter((r) => r !== undefined);
        return { dir, html, screenshot, responses };
      }),

    deleteProfile: (profile) =>
      exclusive(profile, async () => {
        await rm(profileDir(profile), { recursive: true, force: true });
        await rm(identityFile(profile), { force: true });
        // Captures hold signed-in responses; "<profile>-<timestamp>" so that deleting "x" leaves "x-2" alone.
        const captures = new RegExp(`^${profile}-\\d+$`);
        for (const dir of await readdir(paths.captures).catch(() => []))
          if (captures.test(dir)) await rm(join(paths.captures, dir), { recursive: true });
      }),

    close: async () => {
      await Promise.allSettled([...browsers].map((context) => context.then((browser) => browser.close())));
    },
  };
}
