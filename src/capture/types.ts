/**
 * The capture API a plugin uses as `import { defineCapture } from "bookmarkio/capture"`.
 * A plugin's `capture` export runs in the user's browser, as a user script on the plugin's sites,
 * and reports only what the user saved. The same module resolves in Bun (to read the plain data) and in the browser bundle.
 */
import type { Feed, Handoff, Item } from "../contracts";

/** Bumped when CaptureApi gains or changes a method; the extension skips bundles built for a newer runtime than it has. */
export const CAPTURE_RUNTIME = 1;

export interface ResponseRule {
  id: string;
  /** RegExp source tested against the response URL's pathname. */
  path: string;
  /** RegExp source tested against the response URL's host; default is the page's own host. */
  host?: string;
  /** Default ["GET", "POST"]. */
  method?: string[];
  /** Also pass the request body, e.g. a mutation's variables. */
  requestBody?: true;
}

export interface CapturedResponse {
  rule: string;
  method: string;
  url: string;
  status: number;
  text(): string;
  json(): unknown;
  requestJson(): unknown;
}

export interface CaptureApi<Meta = Record<string, unknown>> {
  onResponse(rule: string, handler: (res: CapturedResponse) => void): void;
  /** On the page now or added later; each element once. */
  observe(selector: string, handler: (el: Element) => void): void;
  /** Trusted (user) clicks only. */
  onClick(selector: string, handler: (el: Element) => void): void;
  /** Single-page route changes, and once for the first page. */
  onNavigate(handler: (url: URL) => void): void;
  /** Resolves true as soon as check() holds, false after ms. */
  after(ms: number, check: () => boolean): Promise<boolean>;

  /** Remembered in this page only, so a later saveRef can send the full post. Never leaves the browser. */
  seen(item: Item<Meta>): void;
  save(feed: string, item: Item<Meta> | Handoff): void;
  /** Filled from what the page has seen, else sent as a partial stub. */
  saveRef(feed: string, externalId: string, url?: string): void;
  unsave(feed: string, externalId: string): void;
  identify(who: { handle: string; name?: string; avatar?: string }): void;
  log(message: string): void;
}

export interface CaptureSpec<Meta = Record<string, unknown>> {
  /** Chrome match patterns: "https://x.com/*", "https://*.reddit.com/*", or "*://*\/*" for any site. */
  matches?: string[];
  /** Globs on top of matches, for what match patterns can't say, e.g. "https://*.google.*\/maps/*". */
  globs?: string[];
  /** Self-hosted platforms: also run on each origin the user adds. */
  instances?: { known?: string[]; detect?: { selector: string; attr?: string; startsWith?: string }[] };
  /** Feeds a save can go into. */
  feeds: Feed[];
  /** The responses the hook hands to this extractor, tested before any body is read. */
  responses: ResponseRule[];
  /** Runs once per page load in the plugin's own user-script world. */
  setup(cap: CaptureApi<Meta>): void;
  /** Pages to open and scroll to back up a whole feed. */
  backfill?: { feed: string; url: string; hint?: string }[];
}

/** Marks a plugin's browser capture. Identity at run time; the backend reads the data and bundles setup() for the browser. */
export function defineCapture<Meta = Record<string, unknown>>(spec: CaptureSpec<Meta>): CaptureSpec<Meta> {
  return spec;
}

/** Throws on a capture export the extension could not run. */
export function validateCapture(spec: unknown, plugin: string): asserts spec is CaptureSpec<any> {
  const s = spec as CaptureSpec;
  const fail = (why: string) => { throw new Error(`${plugin} capture: ${why}`); };
  if (!s || typeof s !== "object") fail("not an object");
  if (typeof s.setup !== "function") fail("setup must be a function");
  if (!s.matches?.length && !s.instances) fail("needs matches or instances");
  for (const m of s.matches ?? []) if (typeof m !== "string" || !/^(\*|https?):\/\/[^/]+\/.*$/.test(m)) fail(`bad match pattern ${m}`);
  if (!Array.isArray(s.feeds) || !s.feeds.length || !s.feeds.every((f) => typeof f?.id === "string" && typeof f.name === "string")) fail("feeds must name at least one feed");
  if (!Array.isArray(s.responses)) fail("responses must be a list");
  for (const r of s.responses) {
    if (typeof r?.id !== "string" || typeof r.path !== "string") fail("each response rule needs an id and a path");
    try {
      new RegExp(r.path);
      if (r.host) new RegExp(r.host);
    } catch {
      fail(`response rule ${r.id} has a bad RegExp`);
    }
  }
}
