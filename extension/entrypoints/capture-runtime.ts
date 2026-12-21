/**
 * Runs first in each capture plugin's own user-script world, before that plugin's bundle, and gives it `cap`.
 * The page can't call into this world, but it can dispatch the same response events the hook does, so what a response
 * says is only as trustworthy as the page. Only saved posts can be updated from passive sightings.
 */
import type { CaptureApi, CapturedResponse, CaptureSpec, SavedGroup } from "../../src/capture/types";
import type { Item } from "../../src/contracts";
import { createCaptureOverlay, type OverlayState } from "../lib/capture-overlay";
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

  async function post(record: CaptureRecord) {
    if (!connected) safe("debug", monitor);
    try {
      const index: SavedGroup[] | undefined = await runtime?.sendMessage({ type: "record", record, key });
      if (record.kind !== "identify" || record.who !== who || !Array.isArray(index)) return;
      for (const { ids, ...state } of index) for (const id of ids) {
        const local = saved.get(id);
        saved.set(id, local ? { ...local, feeds: [...new Set([...local.feeds, ...state.feeds])] } : state);
      }
      repaint();
      for (const { item } of seen.values()) if (!fromList.has(item.externalId)) update(item);
    } catch (e) {
      activity(record.item?.externalId ?? "", "Send failed", true);
      debug(`not sent: ${e}`);
    }
  }

  const session = uuid();
  function send(record: Omit<CaptureRecord, "id" | "plugin" | "at" | "who">, listed = false) {
    const full: CaptureRecord = { ...record, id: uuid(), plugin, session, at: listed ? listStamp() : new Date().toISOString(), who };
    if (overlay && record.kind !== "identify") {
      const id = record.item?.externalId ?? record.externalId ?? "";
      const action = record.feed ?? record.kind;
      tracking.set(full.id, { id, action });
      if (tracking.size > 100) tracking.delete(tracking.keys().next().value!);
      const state = record.item?.meta?.captureStub ? "Cache miss" : record.kind === "unsave" ? "Remove" : "Captured";
      activity(id, state + " · " + action);
    }
    if (record.kind === "identify") ready = post(full);
    else void post(full);
  }

  // Items read from a saved list keep the list's order across every page of it scrolled in this document: each is a
  // millisecond older than the one before, counting down from the first. Saves the user makes now are stamped now.
  let listStart = 0;
  let listed = 0;
  const listStamp = () => new Date((listStart ||= Date.now()) - listed++).toISOString();

  let who: Who | undefined;
  let limit = 0;
  let ready = Promise.resolve();
  const fromList = new Set<string>();
  const saved = new Map<string, Omit<SavedGroup, "ids">>();
  let reconcile: CaptureSpec["reconcile"];
  type Entry = { item: Item; detail: boolean; element?: WeakRef<Element> };
  const seen = new Map<string, Entry>();
  const recent = new Set<string>();
  function visible({ element, detail, item }: Entry) {
    if (detail && URL.parse(item.url)?.pathname === location.pathname) return true;
    const el = element?.deref();
    if (!el?.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight;
  }

  function remember(entry: Entry, viewed: boolean) {
    if (!limit) return;
    const id = entry.item.externalId;
    seen.delete(id);
    seen.set(id, entry);
    if (viewed && reconcile) {
      recent.delete(id);
      recent.add(id);
      if (recent.size > 10) recent.delete(recent.keys().next().value!);
    }
    if (seen.size > limit) {
      // Protect recently opened threads. Simple previews use FIFO.
      for (const [key, prior] of seen) {
        if (reconcile && (recent.has(key) || visible(prior))) continue;
        seen.delete(key);
        break;
      }
      if (seen.size > limit) seen.delete(seen.keys().next().value!);
    }
    repaint();
  }

  let overlay: ReturnType<typeof createCaptureOverlay> | undefined;
  const events: OverlayState["events"] = [];
  const tracking = new Map<string, { id: string; action: string }>();
  let paint: ReturnType<typeof setTimeout> | undefined;
  let sampler: ReturnType<typeof setInterval> | undefined;
  let work = 0;
  function measure() {
    const sizes = new WeakMap<Item, number>();
    const encoder = new TextEncoder();
    let start = performance.now();
    work = 0;
    return setInterval(() => {
      const now = performance.now();
      let bytes = 0;
      for (const { item } of seen.values()) {
        if (!sizes.has(item)) sizes.set(item, encoder.encode(JSON.stringify(item)).length);
        bytes += sizes.get(item)!;
      }
      overlay?.resources(bytes, work * 1000 / (now - start));
      start = now;
      work = 0;
    }, 1000);
  }

  function repaint() {
    if (!overlay || paint) return;
    paint = setTimeout(() => {
      paint = undefined;
      overlay?.render({
        plugin, limit, saved: saved.size, events,
        count: seen.size,
        cache: () => Array.from(seen, ([id, entry]) => ({
          id, author: entry.item.author, text: entry.item.text, visible: visible(entry),
          detail: entry.detail, saved: saved.has(id), partial: !!entry.item.partial,
        })).reverse().sort((a, b) => Number(b.visible) - Number(a.visible)),
      });
    }, 100);
  }
  function activity(id: string, label: string, error = false) {
    if (!overlay) return;
    events.unshift({ at: Date.now(), id, label, error });
    if (events.length > 6) events.pop();
    repaint();
  }
  let connected = false;
  function monitor() {
    if (connected || !runtime?.connect) return;
    const port = runtime.connect({ name: plugin });
    connected = true;
    port.onMessage.addListener(({ enabled, id, label, error }) => {
      if (enabled === true && !overlay) {
        overlay = createCaptureOverlay();
        sampler = measure();
        document.addEventListener("scroll", repaint, true);
        repaint();
      } else if (enabled === false) {
        document.removeEventListener("scroll", repaint, true);
        clearInterval(sampler);
        overlay?.destroy();
        overlay = undefined;
        tracking.clear();
        events.length = 0;
      } else {
        const event = tracking.get(id);
        if (event) activity(event.id, label + " · " + event.action, error);
      }
    });
    port.onDisconnect.addListener(() => {
      connected = false;
      document.addEventListener("visibilitychange", () => safe("debug", monitor), { once: true });
    });
  }

  function update(item: Item) {
    if (saved.has(item.externalId)) send({ kind: "update", item });
  }

  // A list fetched twice, or a button pressed twice, sends once per page.
  const sent = new Map<string, string>();
  const once = (key: string, kind: string) => {
    if (sent.get(key) === kind) return false;
    if (sent.size >= 500) sent.delete(sent.keys().next().value!);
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

  function timed<T>(fn: (value: T) => void) {
    return (value: T) => {
      if (!overlay) return fn(value);
      const start = performance.now();
      try { fn(value); } finally { work += performance.now() - start; }
    };
  }

  document.addEventListener("bookmarkio:response", timed<Event>((e) => {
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
        if (!raw.requestBody) return;
        try { return JSON.parse(raw.requestBody); } catch {
          return Object.fromEntries(new URLSearchParams(raw.requestBody));
        }
      },
    };
    for (const handler of responders.get(raw.rule) ?? []) safe(`response ${raw.rule}`, () => handler(res));
  }));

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
  const observePage = () => new MutationObserver(timed<MutationRecord[]>((records) => {
    for (const r of records) {
      if (r.type === "characterData" && r.target.parentElement?.tagName === "SCRIPT") scan(r.target.parentElement);
      for (const node of r.addedNodes)
        if (node instanceof Element) scan(node);
        else if (node.parentElement?.tagName === "SCRIPT") scan(node.parentElement);
    }
  })).observe(document, { childList: true, subtree: true, characterData: true });

  // A list may arrive before the account index. Explicit clicks never wait for it.
  async function fileListed(item: Item, feeds: string[], opened = false) {
    const viewer = who;
    fromList.add(item.externalId);
    await Promise.resolve();
    await ready;
    fromList.delete(item.externalId);
    if (viewer && who !== viewer) return;
    const id = item.externalId;
    const known = saved.get(id);
    for (const feed of feeds) {
      const key = feed + ":" + id;
      if (known?.feeds.includes(feed) || sent.get(key) === "unsave" || !once(key, "save")) continue;
      send({ kind: "save", feed, item }, true);
    }
    if (!known) saved.set(id, { feeds, partial: !!item.partial });
    else if (opened || known.stub || (known.partial && !item.partial)) {
      saved.set(id, { feeds: known.feeds, partial: known.partial && !!item.partial });
      update(item);
    }
  }

  const cap: CaptureApi = {
    onResponse(rule, handler) {
      responders.set(rule, [...(responders.get(rule) ?? []), handler]);
    },
    observe(selector, handler) {
      observers.push({ selector, handler, done: new WeakMap() });
      if (document.readyState !== "loading") scan(document);
    },
    visible(item, element, feeds = []) {
      const prior = seen.get(item.externalId);
      if (prior) item = reconcile?.(prior.item, item) ?? prior.item;
      if (feeds.length) void fileListed(item, feeds, item !== prior?.item && URL.parse(item.url)?.pathname === location.pathname);
      else if (item !== prior?.item) update(item);
      remember({ item, detail: !!prior?.detail, element: new WeakRef(element) }, true);
    },
    seen(item, detail = false, feeds = []) {
      if (!item?.externalId) return;
      if (!feeds.length || detail) update(item);
      const prior = seen.get(item.externalId);
      if (prior && reconcile) item = reconcile(prior.item, item);
      else if (!detail && prior?.detail) item = prior.item;
      if (feeds.length) void fileListed(item, feeds);
      remember({ item, detail: detail || !!prior?.detail, element: prior?.element }, detail);
    },
    save(feed, item, live = false) {
      if ("handoff" in item) {
        if (once(`${feed}:${item.url}`, "save")) send({ kind: "save", feed, handoff: item }, true);
        return;
      }
      if (!live) return cap.seen(item, false, [feed]);
      saved.set(item.externalId, { feeds: [feed], partial: !!item.partial });
      if (once(`${feed}:${item.externalId}`, "save")) send({ kind: "save", feed, item });
    },
    saveRef(feed, externalId, url) {
      const key = `${feed}:${externalId}`;
      const full = seen.get(externalId)?.item;
      if (!saved.has(externalId)) saved.set(externalId, { feeds: [feed], partial: !full || !!full.partial, stub: !full });
      if (full) {
        if (once(key, "save")) send({ kind: "save", feed, item: full });
        return;
      }
      // A stub is marked apart from a full save, so a later full save of the same post (say, from the Bookmarks list) still goes.
      if (sent.get(key) === "save" || !once(key, "stub")) return;
      send({ kind: "save", feed, item: { externalId, url: url ?? location.href, text: url ?? location.href, partial: true, meta: { captureStub: true } } });
    },
    unsave(feed, externalId) {
      if (once(`${feed}:${externalId}`, "unsave")) send({ kind: "unsave", feed, externalId });
    },
    identify(next) {
      if (!next?.handle || next.handle === who?.handle) return;
      saved.clear();
      if (who) {
        tracking.clear();
        events.length = 0;
        fromList.clear();
        sent.clear();
        recent.clear();
        seen.clear();
        repaint();
      }
      who = { handle: next.handle, name: next.name, avatar: next.avatar };
      send({ kind: "identify" });
    },
    log: debug,
  };

  (globalThis as { __bookmarkioCapture?: unknown }).__bookmarkioCapture = {
    start(spec: CaptureSpec) {
      reconcile = spec.reconcile;
      limit = spec.cacheSize ?? 0;
      const announce = () => document.dispatchEvent(new CustomEvent("bookmarkio:announce", { detail: JSON.stringify({ plugin, responses: spec.responses }) }));
      document.addEventListener("bookmarkio:hook", announce);
      announce();
      safe("setup", () => spec.setup(cap));
      if (observers.length) observePage();
      if (!who) send({ kind: "identify" });
      if (document.documentElement) safe("debug", monitor);
      else document.addEventListener("DOMContentLoaded", () => safe("debug", monitor), { once: true });
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });
      else scan(document);
    },
  };
});
