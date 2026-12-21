import { address, api, ApiError, appendHighlight, LOCAL, pair, request, save, token } from "../lib/api";
import {
  captureSettings, catalog, isOn, originsOf, userScriptsState,
  type CaptureRecord, type CaptureSettings, type CatalogPlugin, type Connection, type Request, type Status,
} from "../lib/capture";
import { BROWSERS, detectBrowser } from "../lib/browsers";
import { CAPTURE_RUNTIME, type SavedGroup } from "../../src/capture/types";

const QUEUE_DAYS = 7;
const BATCH = 100;
const QUIET_MS = 2000;
const MAX_RECORD = 2 * 1024 * 1024;
const KINDS = new Set(["save", "unsave", "identify", "update"]);

export default defineBackground(() => {
  // ---- saving: the context menu ----

  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    await browser.contextMenus.removeAll();
    browser.contextMenus.create({ id: "save", title: "Save to Bookmarkio", contexts: ["page", "link"] });
    browser.contextMenus.create({ id: "highlight", title: "Save highlight to Bookmarkio", contexts: ["selection"] });
    // First install opens setup; an update re-registers capture scripts, which the browser clears on update.
    if (reason === "install") await browser.tabs.create({ url: browser.runtime.getURL("/options.html#welcome") });
    void refresh();
  });
  browser.runtime.onStartup.addListener(() => void refresh());

  // The user scripts guide reloads the extension once they're allowed; reopen it where it was and register.
  void browser.storage.local.get("resume").then(async ({ resume }) => {
    if (typeof resume !== "string") return;
    await browser.storage.local.remove("resume");
    await browser.tabs.create({ url: browser.runtime.getURL(`/options.html${resume ? `#${resume}` : ""}`) });
    void refresh();
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    const saving = info.menuItemId === "highlight" ? save(info.pageUrl!).then((b) => appendHighlight(b.id, info.selectionText!)) : save(info.linkUrl ?? info.pageUrl!);
    const ok = await saving.then(() => true, () => false);
    await badge(tab?.id, ok);
  });

  async function badge(tabId: number | undefined, ok: boolean) {
    await browser.action.setBadgeBackgroundColor({ tabId, color: ok ? "#10b981" : "#ef4444" });
    await browser.action.setBadgeText({ tabId, text: ok ? "✓" : "!" });
    await browser.action.setTitle({ tabId, title: ok ? "Saved to Bookmarkio" : "Bookmarkio is not reachable" });
    if (ok) setTimeout(() => void browser.action.setBadgeText({ tabId, text: "" }), 4000);
  }

  // ---- pairing and the plugin list ----

  let connection: Connection = "down";
  const browserName = () => BROWSERS[detectBrowser()].name;
  const scripts = (server: string) => api<{ plugins: CatalogPlugin[] }>("/api/capture/scripts", undefined, server);

  /**
   * Makes sure this browser has a token (the store build on the same computer gets one without a code) and stores the
   * plugins the backend can capture. Throws only for a wrong code, so the setup page can say so.
   */
  async function connect(code?: string) {
    try {
      const server = await address();
      if (code || !(await token())) await pair(browserName(), code);
      const { plugins } = await scripts(server).catch(async (e) => {
        // A revoked token: forget it and pair again once.
        if (!(e instanceof ApiError && e.status === 401) || code) throw e;
        await browser.storage.local.remove("pairing");
        await pair(browserName());
        return scripts(server);
      });
      // The bundles come from the same backend as their catalog.
      await browser.storage.local.set({ catalog: plugins, catalogServer: server });
      connection = "ok";
    } catch (e) {
      connection = e instanceof ApiError && (e.status === 403 || e.status === 401) ? "unpaired" : "down";
      if (code) throw e;
    }
  }

  // ---- capture scripts ----

  let running: string[] = [];
  let missingSites: string[] = [];
  let needsUpdate: string[] = [];

  type Bundle = { hash: string; code: string };

  /**
   * The plugin's browser bundle from the backend whose catalog listed it: the cached one while its hash matches, or when
   * the new one can't be fetched. Cached per backend, so one backend's code never stands in for another's.
   */
  async function bundleFor(p: CatalogPlugin, server: string): Promise<Bundle | undefined> {
    const key = `bundle:${server}:${p.id}`;
    const cached = (await browser.storage.local.get(key))[key] as Bundle | undefined;
    if (cached?.hash === p.hash) return cached;
    const code = await request(`/api/capture/scripts/${p.id}`, undefined, server).then((r) => r.text()).catch(() => undefined);
    if (!code) return cached;
    await browser.storage.local.set({ [key]: { hash: p.hash, code } });
    return { hash: p.hash, code };
  }

  let registering: Promise<void> = Promise.resolve();

  /** Registers exactly the scripts the settings call for, and nothing while capture is off or user scripts are not allowed. */
  function register() {
    registering = registering.then(doRegister, doRegister);
    return registering;
  }

  async function doRegister() {
    const settings = await captureSettings();
    const plugins = await catalog();
    if ((await userScriptsState()) !== "on") {
      running = [];
      return;
    }
    const wanted: CatalogPlugin[] = [];
    const missing: string[] = [];
    const outdated: string[] = [];
    for (const p of plugins) {
      if (!isOn(settings, p.id)) continue;
      if (p.runtime > CAPTURE_RUNTIME) outdated.push(p.id);
      else if (!(await browser.permissions.contains({ origins: originsOf(p.matches) }))) missing.push(p.id);
      else wanted.push(p);
    }
    missingSites = missing;
    needsUpdate = outdated;

    const scripts: Browser.userScripts.RegisteredUserScript[] = [];
    const hashes: string[][] = [];
    const keys = await pluginKeys(wanted.map((p) => p.id));
    const { catalogServer = LOCAL } = (await browser.storage.local.get("catalogServer")) as { catalogServer?: string };
    for (const p of wanted) {
      const bundle = await bundleFor(p, catalogServer).catch(() => undefined);
      if (!bundle) continue;
      hashes.push([p.id, bundle.hash]);
      await browser.userScripts.configureWorld({ worldId: p.id, messaging: true });
      scripts.push({
        id: `plugin-${p.id}`,
        matches: p.matches,
        runAt: "document_start",
        world: "USER_SCRIPT",
        worldId: p.id,
        js: [{ code: `var __bookmarkioPlugin = ${JSON.stringify(p.id)}, __bookmarkioKey = ${JSON.stringify(keys[p.id])};` }, { file: "capture-runtime.js" }, { code: bundle.code }],
      });
    }
    if (scripts.length)
      scripts.unshift({
        id: "hook",
        matches: [...new Set(scripts.flatMap((s) => s.matches ?? []))],
        runAt: "document_start",
        world: "MAIN",
        js: [{ file: "capture-hook.js" }],
      });

    // The hashes of the bundles registered, so an old one kept after a failed fetch is replaced once the new one arrives.
    const signature = JSON.stringify([scripts.map((s) => [s.id, s.matches]), hashes, keys]);
    const existing = await browser.userScripts.getScripts();
    // Kept across restarts like the scripts themselves; an update clears the scripts, which the count catches.
    const { registered } = await browser.storage.local.get("registered");
    if (registered !== signature || existing.length !== scripts.length) {
      if (existing.length) await browser.userScripts.unregister();
      if (scripts.length) await browser.userScripts.register(scripts);
      // Pages loaded before this don't have the new scripts; the popup compares their load time with it.
      await browser.storage.local.set({ registered: signature, registeredAt: Date.now() });
    }
    running = wanted.map((p) => p.id).filter((id) => scripts.some((s) => s.id === `plugin-${id}`));
  }

  let refreshing: Promise<void> = Promise.resolve();

  /**
   * Reconnects and re-registers: on install, update and browser start, every half hour, when the address changes, and
   * to pair with a code. One at a time, so two never pair twice, and calls without a code share the one already
   * waiting, so polls against a backend that doesn't answer don't pile up.
   */
  let plain: Promise<void> | undefined;
  function refresh(code?: string) {
    if (!code && plain) return plain;
    const run = refreshing.then(async () => {
      if (!code && plain === run) plain = undefined; // started: later polls queue a fresh one
      await connect(code);
      await register().catch((e) => console.warn("Bookmarkio could not register capture scripts", e));
      void flush();
    });
    if (!code) plain = run;
    refreshing = run.catch(() => {});
    return run;
  }

  // Creating an alarm that exists restarts its timer, and this runs each time the worker wakes.
  const alarm = (name: string, periodInMinutes: number) =>
    void browser.alarms.get(name).then((a) => void (a || browser.alarms.create(name, { periodInMinutes })));
  alarm("refresh", 30);
  browser.alarms.onAlarm.addListener((alarm) => void (alarm.name === "refresh" ? refresh() : flush()));

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.server) void refresh();
    else if (changes.capture) {
      const settings = changes.capture.newValue as CaptureSettings | undefined;
      for (const port of monitors.keys()) configure(port, settings);
      if (settings?.debug !== (changes.capture.oldValue as CaptureSettings | undefined)?.debug) return;
      void register().then(() => flush());
    }
  });
  browser.permissions.onAdded.addListener(() => void register());
  // A site taken away in the browser's own settings stops that plugin instead of leaving it on with nothing running.
  browser.permissions.onRemoved.addListener(() => void register());

  // ---- records ----

  /** A record waiting to send, with the backend it was captured for, so changing the address never files it elsewhere. */
  type Queued = CaptureRecord & { queuedAt: number; server: string };

  let queueLock: Promise<unknown> = Promise.resolve();
  function withQueue<T>(fn: (q: Queued[]) => [Queued[], T]): Promise<T> {
    const run = queueLock.then(async () => {
      const q = ((await browser.storage.local.get("queue")).queue as Queued[] | undefined) ?? [];
      const [next, out] = fn(q);
      await browser.storage.local.set({ queue: next });
      return out;
    });
    queueLock = run.catch(() => {});
    return run;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Each plugin's secret, injected into its own world only, so a plugin can't send records as another. Kept in local
   * storage: registered scripts outlive a browser restart, and tabs restored with them still carry their key.
   */
  async function pluginKeys(ids: string[]) {
    const { keys = {} } = (await browser.storage.local.get("keys")) as { keys?: Record<string, string> };
    const missing = ids.filter((id) => !keys[id]);
    for (const id of missing) keys[id] = crypto.randomUUID();
    if (missing.length) await browser.storage.local.set({ keys });
    return keys;
  }

  // Only opaque record IDs cross the debug channel. Each tab resolves its own posts.
  const monitors = new Map<Browser.runtime.Port, boolean>();
  function configure(port: Browser.runtime.Port, settings?: CaptureSettings) {
    if (!monitors.has(port)) return;
    const enabled = !!(settings?.debug && isOn(settings, port.name));
    monitors.set(port, enabled);
    try { port.postMessage({ enabled }); } catch { monitors.delete(port); }
  }
  function monitor(port: Browser.runtime.Port) {
    monitors.set(port, false);
    port.onDisconnect.addListener(() => monitors.delete(port));
    void captureSettings().then(settings => configure(port, settings));
  }
  function trace(record: CaptureRecord, label: string, error = false): undefined {
    for (const [port, enabled] of monitors) {
      if (!enabled || port.name !== record.plugin) continue;
      try { port.postMessage({ id: record.id, label, error }); } catch { monitors.delete(port); }
    }
  }

  async function accept(record: CaptureRecord, world?: string, key?: string) {
    if (!record || typeof record !== "object" || !KINDS.has(record.kind) || typeof record.id !== "string") return;
    // A plugin speaks only for itself: Firefox names the sending world; Chrome doesn't, so there its key has to match.
    if (world !== undefined ? record.plugin !== world : !key || key !== (await pluginKeys([]))[record.plugin]) return;
    const settings = await captureSettings();
    if (settings.paused || !isOn(settings, record.plugin)) return trace(record, "Paused", true);
    if (JSON.stringify(record).length > MAX_RECORD) return trace(record, "Too large", true);
    const stamped = { ...record, queuedAt: Date.now(), server: await address() };
    if (record.kind === "identify" && record.session && record.who) {
      await withQueue(q => [q.map(r => r.server === stamped.server && r.plugin === record.plugin && r.session === record.session && !r.who
        ? { ...r, who: record.who } : r), undefined]);
    }
    if (record.kind === "identify") {
      // Return the saved IDs in the existing identification exchange. No browsing history goes to the server.
      const result = await api<{ results: { savedIndex?: SavedGroup[] }[] }>("/api/capture/records", {
        method: "POST", body: { records: [record] },
      }, stamped.server).catch(() => undefined);
      const index = result?.results[0]?.savedIndex;
      if (index) {
        const { queue = [] } = await browser.storage.local.get("queue") as { queue?: Queued[] };
        for (const r of queue) {
          if (r.kind === "save" && r.item && r.server === stamped.server && r.plugin === record.plugin && r.who?.handle === record.who?.handle)
            index.push({ feeds: r.feed ? [r.feed] : [], partial: !!r.item.partial, ids: [r.item.externalId] });
        }
        return index;
      }
    }
    await withQueue((q) => [[...q, stamped], undefined]);
    trace(record, "Queued");
    alarm("flush", 1); // retries while anything waits, until the queue is empty
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), QUIET_MS);
  }

  type Sender = { id?: string; userScriptWorldId?: string };
  const onRecord = (message: unknown, sender: Sender, respond: (index?: SavedGroup[]) => void) => {
    const m = message as { type?: string; record?: CaptureRecord; key?: string };
    if (m?.type !== "record" || !m.record) return;
    void accept(m.record, sender.userScriptWorldId || undefined, m.key).then(respond, () => respond());
    return true;
  };
  // On Firefox the event exists only once userScripts is granted, which setup does after this first ran.
  const listen = () => {
    const ports = browser.runtime.onUserScriptConnect;
    if (ports && !ports.hasListener(monitor)) ports.addListener(monitor);
    const event = browser.runtime.onUserScriptMessage;
    if (event && !event.hasListener(onRecord)) event.addListener(onRecord);
  };
  listen();
  browser.permissions.onAdded.addListener(listen);

  let flushing = false;

  /** Sends what is queued, up to 100 at a time; keeps what the backend says to retry, for up to a week. */
  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      const server = await address();
      // Records the backend asked to retry are passed over for the rest of this flush, so later ones (above all the
      // identify record that would unblock them) still go.
      const waiting = new Set<string>();
      for (;;) {
        const picked = await withQueue((q) => {
          const fresh = q.filter((r) => Date.now() - r.queuedAt < QUEUE_DAYS * 86_400_000);
          const ready = fresh.filter((r) => r.server === server && !waiting.has(r.id));
          return [fresh, [...ready.filter((r) => r.kind === "identify"), ...ready.filter((r) => r.kind !== "identify")]];
        });
        // Read after the queue wait, right before sending: paused or off means nothing leaves, queued records included,
        // and a platform turned off keeps its records too. They wait (up to the usual week) until it's on again.
        const settings = await captureSettings();
        if (settings.paused) return;
        const batch = picked.filter((r) => isOn(settings, r.plugin)).slice(0, BATCH);
        if (!batch.length) {
          if (!waiting.size) await browser.alarms.clear("flush");
          return;
        }
        let results: { id: string; ok: boolean; bookmark?: string; retry?: boolean; error?: string }[];
        try {
          for (const r of batch) trace(r, "Sending");
          // To the backend these records were captured for, even if the address changes meanwhile.
          results = (await api<{ results: typeof results }>("/api/capture/records", { method: "POST", body: { records: batch.map(({ queuedAt: _, server: __, ...r }) => r) } }, server)).results;
        } catch (e) {
          for (const r of batch) trace(r, "Retry pending", true);
          await browser.storage.local.set({ lastError: e instanceof Error ? e.message : String(e) });
          if (e instanceof ApiError && e.status === 401) void refresh();
          return;
        }
        const byId = new Map(results.map(r => [r.id, r]));
        let saved = 0;
        for (const r of batch) {
          const result = byId.get(r.id);
          if (result?.ok && result.bookmark && r.kind === "save") saved++;
          if (!result?.ok) trace(r, result?.retry === false ? "Rejected" : "Retry pending", true);
          else if (r.kind === "save") trace(r, result.bookmark ? "Saved" : r.item?.meta?.captureStub ? "ID only" : "Acknowledged");
          else trace(r, "Sent");
        }
        const done = new Set(results.filter((r) => r.ok || !r.retry).map((r) => r.id));
        // Everything else in the batch, answered or not, is passed over, so each pass sends new records or ends.
        for (const r of batch) if (!done.has(r.id)) waiting.add(r.id);
        await withQueue((q) => [q.filter((r) => !done.has(r.id)), undefined]);
        if (saved) {
          const { savedCount = 0 } = await browser.storage.local.get("savedCount") as { savedCount?: number };
          await browser.storage.local.set({ savedCount: savedCount + saved, lastSavedAt: new Date().toISOString() });
        }
        const error = results.find((r) => !r.ok)?.error;
        if (error) await browser.storage.local.set({ lastError: error });
        // The error stays while records it held back still wait. Chrome's storage drops a key set to undefined rather
        // than clearing it.
        if (!error && !waiting.size) await browser.storage.local.remove("lastError");
      }
    } finally {
      flushing = false;
    }
  }


  // ---- status for the popup and settings ----

  let lastUserScripts: string | undefined;

  async function status(): Promise<Status> {
    // Allowing user scripts in the browser sends no event, so the first status after it changes registers the scripts.
    const scriptsNow = await userScriptsState();
    if (lastUserScripts !== undefined && scriptsNow !== lastUserScripts) await register().catch(() => {});
    lastUserScripts = scriptsNow;
    const server = await address();
    const stored = (await browser.storage.local.get(["queue", "savedCount", "lastSavedAt", "lastError", "setupDone", "registeredAt"])) as {
      queue?: Queued[]; savedCount?: number; lastSavedAt?: string; lastError?: string; setupDone?: boolean; registeredAt?: number;
    };
    const capture = await captureSettings();
    return {
      server,
      connection,
      userScripts: scriptsNow,
      capture,
      catalog: await catalog(),
      running,
      missingSites,
      needsUpdate,
      // Only what would go: a platform switched off holds its records until it's on again or they expire.
      queued: stored.queue?.filter((r) => r.server === server && isOn(capture, r.plugin)).length ?? 0,
      registeredAt: stored.registeredAt,
      sent: stored.savedCount ?? 0,
      lastSentAt: stored.lastSavedAt,
      lastError: stored.lastError,
      setupDone: !!stored.setupDone,
    };
  }

  async function answer(m: Request) {
    switch (m.type) {
      case "status":
        return status();
      case "refresh":
        await refresh();
        return status();
      case "flush":
        await flush();
        return status();
      case "pair":
        try {
          await refresh(m.code);
          return { ok: true, status: await status() };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
    }
  }

  // sendResponse with return true works in every browser; a returned promise does not everywhere yet.
  browser.runtime.onMessage.addListener((message: unknown, sender: Sender, sendResponse: (r: unknown) => void) => {
    if (sender.id !== browser.runtime.id || sender.userScriptWorldId !== undefined) return;
    const m = message as Request;
    if (!m || !["status", "refresh", "flush", "pair"].includes(m.type)) return;
    void answer(m).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  });
});
