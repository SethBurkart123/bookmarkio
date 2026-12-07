import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Camoufox, launchOptions } from "camoufox-js";
import type { BrowserContext, Page } from "playwright-core";
import type { Access, CapturedResponse } from "../contracts.ts";
import { paths } from "../paths.ts";

const HOST_OS = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

type Identity = { config: Record<string, unknown>; firefox_user_prefs: Record<string, unknown> };

function profileDir(accountId: string) {
  // The id names a directory we later delete recursively, so it must not escape paths.profiles.
  if (!/^[\w-]+$/.test(accountId)) throw new Error(`invalid account id: ${accountId}`);
  return join(paths.profiles, accountId);
}

const identityFile = (accountId: string) => `${profileDir(accountId)}.fingerprint.json`;

/** The device this profile presents, generated on first use and replayed on every launch after. */
async function identity(accountId: string): Promise<Identity> {
  const file = Bun.file(identityFile(accountId));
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

/** A profile can be open in only one process, so every operation on one account runs after the previous one. */
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(accountId) ?? Promise.resolve()).then(fn);
  queues.set(accountId, run.catch(() => {}));
  return run;
}

/** Opens the account's browser for the length of fn; it never outlives the call. */
function session<T>(accountId: string, headless: boolean, fn: (context: BrowserContext) => Promise<T>): Promise<T> {
  return exclusive(accountId, async () => {
    const user_data_dir = profileDir(accountId);
    await mkdir(user_data_dir, { recursive: true });
    // Saved keys win over Camoufox's fresh random ones; i_know_what_im_doing silences its manual-config warnings.
    const context = await Camoufox({ headless, user_data_dir, os: HOST_OS, ...(await identity(accountId)), i_know_what_im_doing: true });
    try {
      return await fn(context);
    } finally {
      // Camoufox quits by itself when its last window closes, so the context may already be gone.
      await context.close().catch(() => {});
    }
  });
}

const firstPage = async (context: BrowserContext) => context.pages()[0] ?? (await context.newPage());

export function createAccess(): Access {
  const withPage = <T>(accountId: string, fn: (page: Page) => Promise<T>) =>
    session(accountId, true, async (context) => fn(await firstPage(context)));

  return {
    withPage,

    signIn: (accountId, url) =>
      session(accountId, false, async (context) => {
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

    capture: (accountId, url, { waitMs = 5000, scrolls = 0 } = {}) =>
      withPage(accountId, async (page) => {
        const dir = join(paths.captures, `${accountId}-${Date.now()}`);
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

    deleteProfile: (accountId) =>
      exclusive(accountId, async () => {
        await rm(profileDir(accountId), { recursive: true, force: true });
        await rm(identityFile(accountId), { force: true });
        // Captures hold signed-in responses; "<id>-<timestamp>" so that deleting "x" leaves "x-2" alone.
        const captures = new RegExp(`^${accountId}-\\d+$`);
        for (const dir of await readdir(paths.captures).catch(() => []))
          if (captures.test(dir)) await rm(join(paths.captures, dir), { recursive: true });
      }),
  };
}
