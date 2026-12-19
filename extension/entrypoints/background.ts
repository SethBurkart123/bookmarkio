import { address, api, ApiError, appendHighlight, pair, request, save, token } from "../lib/api";
import {
  captureSettings, catalog, originsOf, RUNTIME, sitesOf, userScriptsState,
  type CaptureRecord, type CatalogPlugin, type Connection, type Request, type Status, type Who,
} from "../lib/capture";
import { BROWSERS, detectBrowser } from "../lib/browsers";

const QUEUE_DAYS = 7;
const BATCH = 100;
const QUIET_MS = 2000;
const MAX_RECORD = 2 * 1024 * 1024;
const KINDS = new Set(["save", "unsave", "identify"]);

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
  let connectionError: string | undefined;
  const browserName = () => BROWSERS[detectBrowser()].name;
  const scripts = () => api<{ plugins: CatalogPlugin[] }>("/api/capture/scripts");

  /**
   * Makes sure this browser has a token (the store build on the same computer gets one without a code) and stores the
   * plugins the backend can capture. Throws only for a wrong code, so the setup page can say so.
   */
  async function connect(code?: string) {
    try {
      if (code || !(await token())) await pair(browserName(), code);
      const { plugins } = await scripts().catch(async (e) => {
        // A revoked token: forget it and pair again once.
        if (!(e instanceof ApiError && e.status === 401) || code) throw e;
        await browser.storage.local.remove("pairing");
        await pair(browserName());
        return scripts();
      });
      await browser.storage.local.set({ catalog: plugins });
      connection = "ok";
      connectionError = undefined;
    } catch (e) {
      connection = e instanceof ApiError && (e.status === 403 || e.status === 401) ? "unpaired" : "down";
      connectionError = e instanceof Error ? e.message : String(e);
      if (code) throw e;
    }
  }

  // ---- capture scripts ----

  let running: string[] = [];
  let missingSites: string[] = [];
  let needsUpdate: string[] = [];

  /** The plugin's browser bundle, from the cache while its hash still matches. */
  async function bundleFor(p: CatalogPlugin): Promise<string | undefined> {
    const key = `bundle:${p.id}`;
    const cached = (await browser.storage.local.get(key))[key] as { hash: string; code: string } | undefined;
    if (cached?.hash === p.hash) return cached.code;
    if (connection !== "ok") return cached?.code;
    const code = await request(`/api/capture/scripts/${p.id}`).then((r) => r.text(), () => undefined);
    if (!code) return cached?.code;
    await browser.storage.local.set({ [key]: { hash: p.hash, code } });
    return code;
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
    if (settings.on)
      for (const p of plugins) {
        if (!settings.plugins[p.id]?.on) continue;
        if (p.runtime > RUNTIME) outdated.push(p.id);
        else if (!(await browser.permissions.contains({ origins: originsOf(sitesOf(p, settings)) }))) missing.push(p.id);
        else wanted.push(p);
      }
    missingSites = missing;
    needsUpdate = outdated;

    const scripts: Browser.userScripts.RegisteredUserScript[] = [];
    for (const p of wanted) {
      const code = await bundleFor(p).catch(() => undefined);
      if (!code) continue;
      try {
        await browser.userScripts.configureWorld({ worldId: p.id, messaging: true });
      } catch {
        await browser.userScripts.configureWorld({ messaging: true }); // no per-world settings (Chrome before 133)
      }
      scripts.push({
        id: `plugin-${p.id}`,
        matches: sitesOf(p, settings),
        includeGlobs: p.globs,
        runAt: "document_start",
        world: "USER_SCRIPT",
        worldId: p.id,
        js: [{ code: `var __bookmarkioPlugin = ${JSON.stringify(p.id)}, __bookmarkioBundle = ${JSON.stringify(p.hash)};` }, { file: "capture-runtime.js" }, { code }],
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

    // The bundle hashes, not the code, say whether a plugin changed: two builds can have the same length.
    const signature = JSON.stringify([scripts.map((s) => [s.id, s.matches, s.includeGlobs]), wanted.map((p) => [p.id, p.hash])]);
    const existing = await browser.userScripts.getScripts();
    const { registered } = await browser.storage.session.get("registered").catch(() => ({ registered: undefined }));
    if (registered !== signature || existing.length !== scripts.length) {
      if (existing.length) await browser.userScripts.unregister();
      if (scripts.length)
        await browser.userScripts.register(scripts).catch(() =>
          // Without worldId support every plugin shares the one user-script world; the hook still names each plugin.
          browser.userScripts.register(scripts.map(({ worldId: _, ...s }) => s)),
        );
      await browser.storage.session.set({ registered: signature }).catch(() => {});
    }
    running = wanted.map((p) => p.id).filter((id) => scripts.some((s) => s.id === `plugin-${id}`));
  }

  let refreshing: Promise<void> = Promise.resolve();

  /**
   * Reconnects and re-registers: on install, update and browser start, every half hour, when the address changes, and
   * to pair with a code. One at a time, so two never pair twice.
   */
  function refresh(code?: string) {
    const run = refreshing.then(async () => {
      await connect(code);
      await register().catch((e) => console.warn("Bookmarkio could not register capture scripts", e));
      void flush();
    });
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
    else if (changes.capture) void register();
  });
  browser.permissions.onAdded.addListener(() => void register());
  // A site taken away in the browser's own settings stops that plugin instead of leaving it on with nothing running.
  browser.permissions.onRemoved.addListener(() => void register());

  // ---- records ----

  type Queued = CaptureRecord & { queuedAt: number };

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

  async function accept(record: CaptureRecord, world?: string) {
    if (!record || typeof record !== "object" || !KINDS.has(record.kind) || typeof record.id !== "string") return;
    // A plugin speaks only for itself: its world names it.
    if (world && record.plugin !== world) return;
    const settings = await captureSettings();
    if (!settings.on || settings.paused || !settings.plugins[record.plugin]?.on) return;
    if (JSON.stringify(record).length > MAX_RECORD) return;
    const { who: known = {} } = (await browser.storage.local.get("who")) as { who?: Record<string, Who> };
    if (record.kind === "identify" && record.who) await browser.storage.local.set({ who: { ...known, [record.plugin]: record.who } });
    const stamped = { ...record, who: record.who ?? known[record.plugin], queuedAt: Date.now() };
    await withQueue((q) => [[...q, stamped], undefined]);
    alarm("flush", 1); // retries while anything waits, until the queue is empty
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), QUIET_MS);
  }

  type Sender = { id?: string; userScriptWorldId?: string };
  const runtime = browser.runtime as typeof browser.runtime & { onUserScriptMessage?: typeof browser.runtime.onMessage };
  runtime.onUserScriptMessage?.addListener((message: unknown, sender: Sender) => {
    const m = message as { type?: string; record?: CaptureRecord };
    if (m?.type === "record" && m.record) void accept(m.record, sender.userScriptWorldId || undefined);
  });

  let flushing = false;

  /** Sends what is queued, up to 100 at a time; keeps what the backend says to retry, for up to a week. */
  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      // Records the backend asked to retry are passed over for the rest of this flush, so later ones (above all the
      // identify record that would unblock them) still go.
      const waiting = new Set<string>();
      for (;;) {
        const batch = await withQueue((q) => {
          const fresh = q.filter((r) => Date.now() - r.queuedAt < QUEUE_DAYS * 86_400_000);
          const ready = fresh.filter((r) => !waiting.has(r.id));
          return [fresh, [...ready.filter((r) => r.kind === "identify"), ...ready.filter((r) => r.kind !== "identify")].slice(0, BATCH)];
        });
        if (!batch.length) {
          if (!waiting.size) await browser.alarms.clear("flush");
          return;
        }
        let results: { id: string; ok: boolean; retry?: boolean; error?: string }[];
        try {
          results = (await api<{ results: typeof results }>("/api/capture/records", { method: "POST", body: { records: batch.map(({ queuedAt: _, ...r }) => r) } })).results;
        } catch (e) {
          await browser.storage.local.set({ lastError: e instanceof Error ? e.message : String(e) });
          if (e instanceof ApiError && e.status === 401) void refresh();
          return;
        }
        const done = new Set(results.filter((r) => r.ok || !r.retry).map((r) => r.id));
        for (const r of results) if (!done.has(r.id)) waiting.add(r.id);
        const sentOk = results.filter((r) => r.ok).length;
        await withQueue((q) => [q.filter((r) => !done.has(r.id)), undefined]);
        const { sent = 0 } = (await browser.storage.local.get("sent")) as { sent?: number };
        await browser.storage.local.set({ sent: sent + sentOk, lastSentAt: new Date().toISOString(), lastError: results.find((r) => !r.ok)?.error });
        // A batch that filed nothing means the backend can't take more now; the next alarm tries again.
        if (!done.size) return;
      }
    } finally {
      flushing = false;
    }
  }

  browser.tabs.onRemoved.addListener(() => void flush());

  // ---- status for the popup and settings ----

  let lastUserScripts: string | undefined;

  async function status(): Promise<Status> {
    // Allowing user scripts in the browser sends no event, so the first status after it changes registers the scripts.
    const scriptsNow = await userScriptsState();
    if (lastUserScripts !== undefined && scriptsNow !== lastUserScripts) await register().catch(() => {});
    lastUserScripts = scriptsNow;
    const stored = (await browser.storage.local.get(["queue", "sent", "lastSentAt", "lastError", "setupDone"])) as {
      queue?: unknown[]; sent?: number; lastSentAt?: string; lastError?: string; setupDone?: boolean;
    };
    return {
      server: await address(),
      connection,
      connectionError,
      userScripts: scriptsNow,
      capture: await captureSettings(),
      catalog: await catalog(),
      running,
      missingSites,
      needsUpdate,
      queued: stored.queue?.length ?? 0,
      sent: stored.sent ?? 0,
      lastSentAt: stored.lastSentAt,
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
