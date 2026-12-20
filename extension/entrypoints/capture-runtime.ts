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
  // the last one seen. Only a plugin that doesn't declare `identifies` sends them after a few seconds without it, and
  // the background fills in who.
  let identifies = false;
  const early: CaptureRecord[] = [];
  const sendEarly = () => early.splice(0).forEach((r) => post({ ...r, who }));
  function send(record: Omit<CaptureRecord, "id" | "plugin" | "at" | "who">, listed = false) {
    const full: CaptureRecord = { ...record, id: uuid(), plugin, at: listed ? listStamp() : new Date().toISOString(), who };
    if (who || record.kind === "identify") return post(full);
    if (!early.length && !identifies) setTimeout(sendEarly, 5000);
    early.push(full);
  }

  // Items read from a saved list keep the list's order across every page of it scrolled in this document: each is a
  // millisecond older than the one before, counting down from the first. Saves the user makes now are stamped now.
  let listStart = 0;
  let listed = 0;
  const listStamp = () => new Date((listStart ||= Date.now()) - listed++).toISOString();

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
  const observers: { selector: string; handler: (el: Element) => void; done: WeakMap<Element, number> }[] = [];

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

  // A script's text can arrive after the element (streamed HTML), so a script is handed over again whenever it has more
  // text than when last seen, and an empty one waits for its text.
  const length = (el: Element) => (el.tagName === "SCRIPT" ? el.textContent?.length ?? 0 : 1);
  function scan(root: Element | Document) {
    for (const o of observers)
      for (const el of [...(root instanceof Element && root.matches(o.selector) ? [root] : []), ...root.querySelectorAll(o.selector)]) {
        const n = length(el);
        if (n > (o.done.get(el) ?? 0)) {
          o.done.set(el, n);
          safe(`observe ${o.selector}`, () => o.handler(el));
        }
      }
  }
  // Each added element as it arrives, so one a page removes again soon after (X's inline data scripts) is still seen.
  new MutationObserver((records) => {
    if (!observers.length) return;
    for (const r of records) {
      if (r.type === "characterData" && r.target.parentElement?.tagName === "SCRIPT") scan(r.target.parentElement);
      for (const node of r.addedNodes)
        if (node instanceof Element) scan(node);
        else if (node.parentElement?.tagName === "SCRIPT") scan(node.parentElement);
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });

  const cap: CaptureApi = {
    onResponse(rule, handler) {
      responders.set(rule, [...(responders.get(rule) ?? []), handler]);
    },
    observe(selector, handler) {
      observers.push({ selector, handler, done: new WeakMap() });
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
        if (once(`${feed}:${item.url}`, "save")) send({ kind: "save", feed, handoff: item }, true);
        return;
      }
      cap.seen(item);
      if (once(`${feed}:${item.externalId}`, "save")) send({ kind: "save", feed, item }, true);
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
      if (who) sent.clear(); // another account: what this page sent before was for the last one
      who = { handle: next.handle, name: next.name, avatar: next.avatar };
      send({ kind: "identify" });
      sendEarly();
    },
    log: debug,
  };

  (globalThis as { __bookmarkioCapture?: unknown }).__bookmarkioCapture = {
    start(spec: CaptureSpec) {
      identifies = spec.identifies === true;
      const announce = () => document.dispatchEvent(new CustomEvent("bookmarkio:announce", { detail: JSON.stringify({ plugin, responses: spec.responses }) }));
      document.addEventListener("bookmarkio:hook", announce);
      announce();
      safe("setup", () => spec.setup(cap));
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });
      else scan(document);
    },
  };
});
