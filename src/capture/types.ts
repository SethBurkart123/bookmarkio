/**
 * The capture API a plugin uses as `import { defineCapture } from "bookmarkio/capture"`.
 * A plugin's `capture` export runs in the user's browser, as a user script on the plugin's sites,
 * and reports only what the user saved. The same module resolves in Bun (to read the plain data) and in the browser bundle.
 */
import type { Feed, Handoff, Item } from "../contracts";

/** Bumped when CaptureApi gains or changes a method; the extension skips bundles built for a newer runtime than it has. */
export const CAPTURE_RUNTIME = 4;

export interface ResponseRule {
  id: string;
  /** RegExp source tested against the response URL's pathname. */
  path: string;
  /** RegExp source tested against the response URL's host; default is the page's own host. */
  host?: string;
  /** Default ["GET", "POST"]. */
  method?: string[];
  /** Only these top-level JSON or form fields are needed to correlate the action with a post. */
  requestBody?: true | string[];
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

/** IDs sharing one set of memberships and detail level. No post contents leave the library. */
export type SavedGroup = { feeds: string[]; partial: boolean; stub?: boolean; ids: string[] };

export interface CaptureApi<Meta = Record<string, unknown>> {
  onResponse(rule: string, handler: (res: CapturedResponse) => void): void;
  /** On the page now or added later; each element once. */
  observe(selector: string, handler: (el: Element) => void): void;

  /** Positive viewer state also repairs saves made elsewhere. Never infer removal from a missing flag. */
  seen(item: Item<Meta>, opened?: boolean, savedIn?: string[]): void;
  /** A visible post takes priority over prefetches. */
  visible(item: Item<Meta>, element: Element, savedIn?: string[]): void;
  /** An item listed in a saved feed (a Bookmarks page): items keep the list's order, newest first, across pages. */
  save(feed: string, item: Item<Meta> | Handoff, live?: boolean): void;
  /** A save the user just made, by id: filled from what the page has seen, else sent as a partial stub. */
  saveRef(feed: string, externalId: string, url?: string): void;
  unsave(feed: string, externalId: string): void;
  identify(who: { handle: string; name?: string; avatar?: string }): void;
  log(message: string): void;
}

export interface CaptureSpec<Meta = Record<string, unknown>> {
  /** Opt in only if a later action reports just an ID. Defaults to no post cache. */
  cacheSize?: number;
  /** Chrome match patterns: "https://x.com/*", "https://*.reddit.com/*", or "*://*\/*" for any site. */
  matches: string[];
  /** A list feed accepts "id/list name" for a platform’s user-created collections. */
  feeds: (Feed & { lists?: boolean })[];
  /** The responses the hook hands to this extractor, tested before any body is read. */
  responses: ResponseRule[];
  /** Runs once per page load in the plugin's own user-script world. */
  setup(cap: CaptureApi<Meta>): void;
  /** Reconcile a later sighting with the saved version, without changing filing. */
  reconcile?(stored: Item<Meta>, item: Item<Meta>): Item<Meta>;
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
  if (!Array.isArray(s.matches) || !s.matches.length) fail("needs matches");
  for (const m of s.matches) if (typeof m !== "string" || !/^(\*|https?):\/\/[^/]+\/.*$/.test(m)) fail(`bad match pattern ${m}`);
  if (!Array.isArray(s.feeds) || !s.feeds.length || !s.feeds.every((f) => typeof f?.id === "string" && typeof f.name === "string")) fail("feeds must name at least one feed");
  if (s.cacheSize !== undefined && (!Number.isInteger(s.cacheSize) || s.cacheSize < 0 || s.cacheSize > 100)) fail("cacheSize must be between 0 and 100");
  if (!Array.isArray(s.responses)) fail("responses must be a list");
  for (const r of s.responses) {
    if (typeof r?.id !== "string" || typeof r.path !== "string") fail("each response rule needs an id and a path");
    if (r.requestBody !== undefined && r.requestBody !== true && !(Array.isArray(r.requestBody) && r.requestBody.every(k => typeof k === "string")))
      fail("requestBody must be true or a list of field names");
    try {
      new RegExp(r.path);
      if (r.host) new RegExp(r.host);
    } catch {
      fail(`response rule ${r.id} has a bad RegExp`);
    }
  }
}

/** A site can wrap a timeline in several different query results. Stop at each matched item. */
export function visitRecords(value: unknown, visit: (row: Record<string, any>) => boolean | void, depth = 0) {
  if (!value || typeof value !== "object" || depth > 32) return;
  if (!Array.isArray(value) && visit(value)) return;
  for (const child of Object.values(value)) if (typeof child === "object") visitRecords(child, visit, depth + 1);
}

/** Only confirmed changes count. A failed mutation can still have HTTP status 200. */
export function successful(res: CapturedResponse) {
  if (res.status < 200 || res.status >= 300) return false;
  const body = res.json() as Record<string, any> | undefined;
  if (res.text().trimStart().startsWith("<") && /<form[^>]+(?:login|sign_in)/i.test(res.text())) return false;
  return !body?.error && !body?.errors?.length && !body?.json?.errors?.length && body?.success !== false && body?.status !== "fail";
}

/** For controls that confirm a change in place, scope observation to one control and one user gesture. */
export function onToggle(selector: string, prepare: (control: Element) => (() => boolean) | undefined) {
  document.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const el = event.composedPath().find((n): n is Element => n instanceof Element && n.matches(selector));
    if (!el) return;
    const confirmed = prepare(el);
    if (!confirmed) return;
    const observer = new MutationObserver(() => {
      if (confirmed()) observer.disconnect();
    });
    observer.observe(el, { attributes: true, childList: true, subtree: true, characterData: true });
    setTimeout(() => observer.disconnect(), 5000);
  }, { capture: true, passive: true });
}
