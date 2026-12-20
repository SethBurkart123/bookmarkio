/**
 * Runs first in each capture plugin's own user-script world, before that plugin's bundle, and gives it `cap`.
 * The page can't call into this world, but it can dispatch the same response events the hook does, so what a response
 * says is only as trustworthy as the page. Sightings stay here, in page memory; only saves, unsaves and who is signed in
 * go to the background, which checks and queues them.
 */
import type { CaptureApi, CapturedResponse, CaptureSpec } from "../../src/capture/types";
import type { Item } from "../../src/contracts";
import type { CaptureRecord, Who } from "../lib/capture";

declare const __bookmarkioPlugin: string;
declare const __bookmarkioKey: string;

export default defineUnlistedScript(() => {
  const plugin = __bookmarkioPlugin;
  const key = __bookmarkioKey;
  const runtime = (globalThis as { chrome?: typeof browser }).chrome?.runtime ?? (globalThis as { browser?: typeof browser }).browser?.runtime;
  const debug = (m: string) => console.debug(`[Bookmarkio ${plugin}] ${m}`);

  // randomUUID needs a secure context, and a plugin may match plain-http pages ("*://…").
  const uuid = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

  function post(record: CaptureRecord) {
    try {
      void runtime?.sendMessage({ type: "record", record, key })?.catch?.((e: unknown) => debug(`not sent: ${e}`));
    } catch (e) {
      debug(`not sent: ${e}`);
    }
  }

  // Saves made before the page names its account wait for identify(), so they file under this page's account and not
  // the last one seen. A plugin that never identifies sends them after a few seconds, and the background fills in who.
  const early: CaptureRecord[] = [];
  const sendEarly = () => early.splice(0).forEach((r) => post({ ...r, who }));
  function send(record: Omit<CaptureRecord, "id" | "plugin" | "at" | "who">) {
    const full: CaptureRecord = { ...record, id: uuid(), plugin, at: stamp(), who };
    if (who || record.kind === "identify") return post(full);
    if (!early.length) setTimeout(sendEarly, 5000);
    early.push(full);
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

  const responders = new Map<string, ((res: CapturedResponse) => void)[]>();
  const observers: { selector: string; handler: (el: Element) => void; done: WeakSet<Element> }[] = [];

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
    const res: CapturedResponse = {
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

  const cap: CaptureApi = {
    onResponse(rule, handler) {
      responders.set(rule, [...(responders.get(rule) ?? []), handler]);
    },
    observe(selector, handler) {
      observers.push({ selector, handler, done: new WeakSet() });
      if (document.readyState !== "loading") scan(document);
    },
    seen(item) {
      if (!item?.externalId) return;
      seen.delete(item.externalId);
      seen.set(item.externalId, item);
      if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
    },
    save(feed, item) {
      if ("handoff" in item) {
        if (once(`${feed}:${item.url}`, "save")) send({ kind: "save", feed, handoff: item });
        return;
      }
      cap.seen(item);
      if (once(`${feed}:${item.externalId}`, "save")) send({ kind: "save", feed, item });
    },
    saveRef(feed, externalId, url) {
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
    unsave(feed, externalId) {
      if (once(`${feed}:${externalId}`, "unsave")) send({ kind: "unsave", feed, externalId });
    },
    identify(next) {
      if (!next?.handle || next.handle === who?.handle) return;
      who = { handle: next.handle, name: next.name, avatar: next.avatar };
      send({ kind: "identify" });
      sendEarly();
    },
    log: debug,
  };

  (globalThis as { __bookmarkioCapture?: unknown }).__bookmarkioCapture = {
    start(spec: CaptureSpec) {
      const announce = () => document.dispatchEvent(new CustomEvent("bookmarkio:announce", { detail: JSON.stringify({ plugin, responses: spec.responses }) }));
      document.addEventListener("bookmarkio:hook", announce);
      announce();
      safe("setup", () => spec.setup(cap));
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });
      else scan(document);
    },
  };
});
