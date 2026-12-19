/**
 * Runs first in each capture plugin's own user-script world, before that plugin's bundle, and gives it `cap`.
 * The page cannot reach this world. Sightings stay here, in page memory; only saves, unsaves and who is signed in go to the
 * background, which checks and queues them.
 */
import type { CaptureRecord, Who } from "../lib/capture";

declare const __bookmarkioPlugin: string;
declare const __bookmarkioBundle: string;

type Item = NonNullable<CaptureRecord["item"]>;
type Spec = {
  responses: { id: string; path: string; host?: string; method?: string[]; requestBody?: true }[];
  setup(cap: unknown): void;
};

export default defineUnlistedScript(() => {
  const plugin = __bookmarkioPlugin;
  const bundle = __bookmarkioBundle;
  const runtime = (globalThis as { chrome?: typeof browser }).chrome?.runtime ?? (globalThis as { browser?: typeof browser }).browser?.runtime;
  const debug = (m: string) => console.debug(`[Bookmarkio ${plugin}] ${m}`);

  // randomUUID needs a secure context; a plain-http self-hosted instance has none.
  const uuid = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

  function send(record: Omit<CaptureRecord, "id" | "plugin" | "bundle" | "at" | "who">) {
    const full: CaptureRecord = { ...record, id: uuid(), plugin, bundle, at: stamp(), who };
    try {
      void runtime?.sendMessage({ type: "record", record: full })?.catch?.((e: unknown) => debug(`not sent: ${e}`));
    } catch (e) {
      debug(`not sent: ${e}`);
    }
  }

  // Saves in one burst (a list page) keep their order: each is a millisecond older than the one before.
  let burst = 0;
  let burstAt = 0;
  function stamp() {
    const now = Date.now();
    if (now !== burstAt) {
      burstAt = now;
      burst = 0;
    }
    return new Date(now - burst++).toISOString();
  }

  let who: Who | undefined;
  const seen = new Map<string, Item>();
  const SEEN_MAX = 3000;
  // A list fetched twice, or a button pressed twice, sends once per page.
  const sent = new Map<string, string>();
  const once = (key: string, kind: string) => {
    if (sent.get(key) === kind) return false;
    sent.set(key, kind);
    return true;
  };

  const responders = new Map<string, ((res: unknown) => void)[]>();
  const observers: { selector: string; handler: (el: Element) => void; done: WeakSet<Element> }[] = [];
  const navigators: ((url: URL) => void)[] = [];

  const safe = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      debug(`${what} failed: ${e instanceof Error ? e.message : e}`);
    }
  };

  document.addEventListener("bookmarkio:response", (e) => {
    let raw: { plugin: string; rule: string; method: string; url: string; status: number; body: string; requestBody?: string };
    try {
      raw = JSON.parse(String((e as CustomEvent).detail));
    } catch {
      return;
    }
    if (raw.plugin !== plugin) return;
    let parsed: unknown;
    let parsedOnce = false;
    const res = {
      rule: raw.rule, method: raw.method, url: raw.url, status: raw.status,
      text: () => raw.body,
      json: () => {
        if (!parsedOnce) {
          parsedOnce = true;
          try { parsed = JSON.parse(raw.body); } catch { parsed = undefined; }
        }
        return parsed;
      },
      requestJson: () => {
        try { return raw.requestBody ? JSON.parse(raw.requestBody) : undefined; } catch { return undefined; }
      },
    };
    for (const handler of responders.get(raw.rule) ?? []) safe(`response ${raw.rule}`, () => handler(res));
  });

  function scan(root: ParentNode) {
    for (const o of observers)
      for (const el of root.querySelectorAll(o.selector))
        if (!o.done.has(el)) {
          o.done.add(el);
          safe(`observe ${o.selector}`, () => o.handler(el));
        }
  }
  let scanQueued = false;
  new MutationObserver(() => {
    if (scanQueued || !observers.length) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scan(document);
    });
  }).observe(document, { childList: true, subtree: true });

  let last = "";
  const navigated = () => {
    if (location.href === last) return;
    last = location.href;
    for (const n of navigators) safe("navigate", () => n(new URL(location.href)));
  };
  setInterval(navigated, 400);
  addEventListener("popstate", navigated);

  const cap = {
    onResponse(rule: string, handler: (res: unknown) => void) {
      responders.set(rule, [...(responders.get(rule) ?? []), handler]);
    },
    observe(selector: string, handler: (el: Element) => void) {
      observers.push({ selector, handler, done: new WeakSet() });
      if (document.readyState !== "loading") scan(document);
    },
    onClick(selector: string, handler: (el: Element) => void) {
      document.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        const el = (e.target as Element | null)?.closest?.(selector);
        if (el) safe(`click ${selector}`, () => handler(el));
      }, true);
    },
    onNavigate(handler: (url: URL) => void) {
      navigators.push(handler);
      if (last) safe("navigate", () => handler(new URL(location.href)));
    },
    after(ms: number, check: () => boolean) {
      return new Promise<boolean>((done) => {
        const until = Date.now() + ms;
        const tick = () => {
          let ok = false;
          try { ok = check(); } catch { /* not yet */ }
          if (ok) done(true);
          else if (Date.now() >= until) done(false);
          else setTimeout(tick, 100);
        };
        tick();
      });
    },
    seen(item: Item) {
      if (!item?.externalId) return;
      seen.delete(item.externalId);
      seen.set(item.externalId, item);
      if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
    },
    save(feed: string, item: Item | { handoff: true; url: string; title?: string }) {
      if ("handoff" in item && item.handoff === true) {
        const handoff = item as { handoff: true; url: string; title?: string };
        if (once(`${feed}:${handoff.url}`, "save")) send({ kind: "save", feed, handoff });
        return;
      }
      const post = item as Item;
      cap.seen(post);
      if (once(`${feed}:${post.externalId}`, "save")) send({ kind: "save", feed, item: post });
    },
    saveRef(feed: string, externalId: string, url?: string) {
      const key = `${feed}:${externalId}`;
      const full = seen.get(externalId);
      if (full) {
        if (once(key, "save")) send({ kind: "save", feed, item: full });
        return;
      }
      // A stub is marked apart from a full save, so a later full save of the same post (say, from the Bookmarks list) still goes.
      if (sent.get(key) === "save" || !once(key, "stub")) return;
      send({ kind: "save", feed, item: { externalId, url: url ?? location.href, text: "", partial: true, meta: { captureStub: true } } });
    },
    unsave(feed: string, externalId: string) {
      if (once(`${feed}:${externalId}`, "unsave")) send({ kind: "unsave", feed, externalId });
    },
    identify(next: Who) {
      if (!next?.handle || next.handle === who?.handle) return;
      who = { handle: next.handle, name: next.name, avatar: next.avatar };
      send({ kind: "identify" });
    },
    log: debug,
  };

  (globalThis as { __bookmarkioCapture?: unknown }).__bookmarkioCapture = {
    start(spec: Spec) {
      const announce = () => document.dispatchEvent(new CustomEvent("bookmarkio:announce", { detail: JSON.stringify({ plugin, responses: spec.responses }) }));
      document.addEventListener("bookmarkio:hook", announce);
      announce();
      safe("setup", () => spec.setup(cap));
      const ready = () => {
        scan(document);
        navigated();
      };
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready, { once: true });
      else ready();
    },
  };
});
