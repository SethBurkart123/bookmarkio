import { expect, jest, test } from "bun:test";
import type { Page } from "playwright-core";
import youtube, { captions } from "../plugins/youtube";
import { NeedsAuth } from "../src/contracts";

const url = new URL("https://www.youtube.com/watch?v=abcdefghijk");
const account = { id: "youtube", plugin: "youtube", profile: "test", status: "idle", enabled: true } as const;
const never = new Promise<never>(() => {});

/** A page whose document holds these scripts; waitForFunction resolves once its function returns something, as Playwright polls. */
function fetchWith(scripts: string[], { loads = true } = {}) {
  // The page's document only while its function runs: a global document left behind would look like a browser to later imports.
  const run = <T>(fn: (arg?: unknown) => T, arg?: unknown) => {
    (globalThis as any).document = { scripts: scripts.map((textContent) => ({ textContent })) };
    try {
      return fn(arg);
    } finally {
      delete (globalThis as any).document;
    }
  };
  const page = {
    url: () => url.href,
    waitForTimeout: async () => {},
    goto: (_: string, { waitUntil }: { waitUntil?: string } = {}) =>
      waitUntil === "commit" || loads ? Promise.resolve({ status: () => 200 }) : never,
    waitForFunction: async (fn: () => unknown) => {
      const value = run(fn);
      return value ? { jsonValue: async () => value } : never;
    },
    waitForLoadState: () => (loads ? Promise.resolve() : never),
    evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => run(fn, arg),
  } as unknown as Page;
  return youtube.fetch!({ page, account, settings: {}, log() {} }, url);
}

test("a signed-out document fails with NeedsAuth before it finishes loading", async () => {
  const start = performance.now();
  const error = await fetchWith(['ytcfg.set({"LOGGED_IN":false,"INNERTUBE_CONTEXT":{}});'], { loads: false }).catch((e) => e);
  expect(error).toBeInstanceOf(NeedsAuth);
  expect(performance.now() - start).toBeLessThan(1000);
});

test("a page that never finishes loading hits the ceiling, naming what it waited for", async () => {
  jest.useFakeTimers();
  try {
    const result = fetchWith(['ytcfg.set({"LOGGED_IN":true,"INNERTUBE_CONTEXT":{}});'], { loads: false }).catch((e) => e);
    for (let i = 0; i < 100; i++) await Promise.resolve(); // let fetch reach the load wait
    jest.advanceTimersByTime(15_000);
    expect((await result).message).toBe("YouTube gave no complete page in time");
  } finally {
    jest.useRealTimers();
  }
});

test("captions are the creator's in the spoken language, else YouTube's speech recognition, never a translation", () => {
  const track = (name: string) => [{ ext: "vtt", url: `${name}.vtt` }, { ext: "json3", url: name }];
  const asr = { "ko-orig": track("ko-orig"), ko: track("ko"), "en-ko": track("en-ko") };
  expect(captions({ language: "ko", subtitles: { en: track("en"), ko: track("ko-own") }, automatic_captions: asr })).toEqual({ url: "ko-own", auto: false });
  expect(captions({ language: null, subtitles: { live_chat: track("chat") }, automatic_captions: asr })).toEqual({ url: "ko-orig", auto: true });
  expect(captions({ language: "ko", subtitles: { en: track("en") }, automatic_captions: {} })).toEqual({ url: "en", auto: false });
  expect(captions({ subtitles: {}, automatic_captions: { "en-ko": track("en-ko") } })).toBeUndefined();
});
