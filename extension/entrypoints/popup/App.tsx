import { ArrowRightIcon, CheckIcon, LinkIcon, PauseIcon, PlugZapIcon, RadioIcon, SettingsIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { address, api, ApiError, appendHighlight, lookup, reach, save, type Bookmark, type Facets } from "../../lib/api";
import { addInstance, turnOn } from "../../lib/actions";
import { pluginForUrl, updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, cn, Dot, FIELD, listOf, Mark, PlatformMark, plural } from "../../components/ui";

type Tab = Browser.tabs.Tab;

const openSettings = (hash = "") => {
  void browser.tabs.create({ url: browser.runtime.getURL(`/options.html${hash}`) });
  window.close();
};

export function App() {
  const [tab, setTab] = useState<Tab>();
  const [facets, setFacets] = useState<Facets>();
  const [stored, setStored] = useState<Bookmark>();
  const [problem, setProblem] = useState<"down" | "unpaired">();
  const [tags, setTags] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [highlight, setHighlight] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [status] = useStatus(4000);
  const saveable = !!tab?.url && /^https?:/.test(tab.url);

  async function load() {
    const [current] = await browser.tabs.query({ active: true, currentWindow: true });
    setTab(current);
    try {
      const [f, b] = await Promise.all([api<Facets>("/api/facets"), current?.url && /^https?:/.test(current.url) ? lookup(current.url) : undefined]);
      setFacets(f);
      setProblem(undefined);
      if (b) {
        setStored(b);
        setTags(b.tags);
        setNote(b.note ?? "");
      }
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 403 ? "unpaired" : "down");
    }
    // Text selected on the page becomes a highlight; pages scripts cannot reach (chrome://, the store) have none.
    const [selected] = current?.id && /^https?:/.test(current.url ?? "")
      ? await browser.scripting.executeScript({ target: { tabId: current.id }, func: () => getSelection()?.toString() ?? "" }).catch(() => [])
      : [];
    const text = String(selected?.result ?? "").trim();
    if (text) {
      setHighlight(text);
      setDirty(true);
    }
  }

  useEffect(() => {
    void load();
    const keys = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") window.close();
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, []);

  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };
  const addTag = (name: string) => {
    if (name.trim() && !tags.includes(name.trim())) edit(setTags)([...tags, name.trim()]);
    setDraft("");
  };

  function onTagKey(e: KeyboardEvent<HTMLInputElement>) {
    if ((e.key === "Enter" || e.key === ",") && draft.trim()) {
      e.preventDefault();
      addTag(draft);
    } else if (e.key === "Backspace" && !draft && tags.length) edit(setTags)(tags.slice(0, -1));
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!tab?.url || saving) return;
    const all = draft.trim() && !tags.includes(draft.trim()) ? [...tags, draft.trim()] : tags;
    setSaving(true);
    try {
      const b = stored
        ? await api<Bookmark>(`/api/bookmarks/${encodeURIComponent(stored.id)}`, {
            method: "PATCH", // differences only, so another writer's tags and note survive
            body: { addTags: all.filter((t) => !stored.tags.includes(t)), removeTags: stored.tags.filter((t) => !all.includes(t)), ...(note !== (stored.note ?? "") && { note, expectedNote: stored.note ?? "" }) },
          })
        : await save(tab.url, { tags: all, note: note || undefined });
      if (highlight) {
        b.note = (await appendHighlight(b.id, highlight)).bookmark.note;
        setNote(b.note ?? "");
        setHighlight("");
      }
      setStored(b);
      setTags(b.tags);
      setDraft("");
      setDirty(false);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col">
      <header className="flex h-12 items-center gap-2 border-b px-4">
        <Mark className="size-[18px]" />
        <span className="font-semibold text-[13.5px] tracking-[-0.01em]">Bookmarkio</span>
        <span className="flex-1" />
        <button aria-label="Settings" onClick={() => openSettings()} className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
          <SettingsIcon className="size-4" />
        </button>
      </header>

      {problem ? (
        <Unreachable problem={problem} onRetry={load} />
      ) : !tab || !facets ? (
        <div className="h-56" />
      ) : (
        <>
          <form
            className="flex animate-rise flex-col gap-3 p-4"
            onSubmit={submit}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(e);
            }}
          >
            <PageCard tab={tab} saved={!!stored} />
            {saveable ? (
              <>
                <TagField tags={tags} draft={draft} facets={facets} setDraft={setDraft} onKey={onTagKey} remove={(t) => edit(setTags)(tags.filter((x) => x !== t))} />
                {highlight && (
                  <blockquote className="relative animate-rise rounded-[10px] border-brand/50 border-s-2 bg-accent py-2 ps-3 pe-8 text-[12.5px] leading-relaxed">
                    <p className="line-clamp-4 whitespace-pre-line">{highlight}</p>
                    <button type="button" aria-label="Drop highlight" onClick={() => setHighlight("")} className="absolute end-1.5 top-1.5 grid size-5 place-items-center rounded-full text-muted-foreground hover:text-foreground">
                      <XIcon className="size-3" />
                    </button>
                  </blockquote>
                )}
                <textarea
                  placeholder="Add a note"
                  rows={2}
                  className={cn(FIELD, "resize-none py-2 text-[13px] leading-relaxed")}
                  value={note}
                  onChange={(e) => edit(setNote)(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && void submit(e)}
                />
                {error && <p className="text-[12px] text-destructive-foreground">{error}</p>}
                <SaveButton saved={!!stored && !dirty} update={!!stored} busy={saving} />
              </>
            ) : (
              <p className="rounded-[10px] bg-muted px-3 py-2.5 text-[12.5px] text-muted-foreground">This page can't be saved. Paste a link below instead.</p>
            )}
          </form>
          <PasteLink current={tab.url} />
        </>
      )}

      {status && tab && <CaptureStrip status={status} tab={tab} />}
    </div>
  );
}

function PageCard({ tab, saved }: { tab: Tab; saved: boolean }) {
  const host = tab.url ? URL.parse(tab.url)?.host : undefined;
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-[10px] border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        {tab.favIconUrl ? <img src={tab.favIconUrl} alt="" className="size-[18px]" /> : <span className="font-semibold text-[13px] text-muted-foreground">{(host ?? "?")[0]?.toUpperCase()}</span>}
      </span>
      <div className="min-w-0 flex-1 pt-px">
        <div className="line-clamp-2 font-medium text-[13.5px] leading-snug tracking-[-0.01em]">{tab.title || host}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <span className="truncate">{host}</span>
          {saved && (
            <span className="inline-flex animate-pop items-center gap-1 rounded-full bg-success/12 px-1.5 py-px font-medium text-[11px] text-success-foreground">
              <CheckIcon className="size-3" strokeWidth={3} /> Saved
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function TagField({ tags, draft, facets, setDraft, onKey, remove }: {
  tags: string[]; draft: string; facets: Facets; setDraft(v: string): void; onKey(e: KeyboardEvent<HTMLInputElement>): void; remove(t: string): void;
}) {
  const colors = new Map(facets.tags.map((t) => [t.name, t.color]));
  return (
    <label className={cn(FIELD, "flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1")}>
      {tags.map((t) => (
        <span
          key={t}
          style={{ "--tag": colors.get(t) ? `var(--tag-${colors.get(t)})` : "var(--color-neutral-500)" } as CSSProperties}
          className="inline-flex h-6 max-w-full animate-pop items-center gap-0.5 rounded-full border border-[color-mix(in_oklab,var(--tag)_32%,transparent)] bg-[color-mix(in_oklab,var(--tag)_12%,transparent)] ps-2 pe-0.5 font-medium text-[12px] text-[color-mix(in_oklab,var(--tag)_62%,black)] dark:text-[color-mix(in_oklab,var(--tag)_55%,white)]"
        >
          <span className="truncate">{t}</span>
          <button type="button" tabIndex={-1} aria-label={`Remove ${t}`} onClick={() => remove(t)} className="grid size-5 place-items-center rounded-full opacity-60 hover:opacity-100">
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <input
        autoFocus
        list="tags"
        placeholder={tags.length ? "" : "Add tags"}
        className="h-7 min-w-16 flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-muted-foreground/80"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
      />
      <datalist id="tags">
        {facets.tags.filter((t) => !tags.includes(t.name)).map((t) => <option key={t.name} value={t.name} />)}
      </datalist>
    </label>
  );
}

function SaveButton({ saved, update, busy }: { saved: boolean; update: boolean; busy: boolean }) {
  if (saved)
    return (
      <Button type="submit" variant="success" disabled size="lg" className="w-full">
        <CheckIcon className="animate-pop" strokeWidth={3} /> Saved to Bookmarkio
      </Button>
    );
  return (
    <Button type="submit" size="lg" busy={busy} className="w-full">
      {update ? "Save changes" : "Save page"}
      {!busy && (
        <kbd className="absolute end-3 grid h-5 min-w-5 place-items-center rounded-[5px] border border-primary-foreground/20 px-1 font-sans text-[11px] text-primary-foreground/60">⏎</kbd>
      )}
    </Button>
  );
}

function PasteLink({ current }: { current?: string }) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "saved" | { error: string }>("idle");
  const input = useRef<HTMLInputElement>(null);
  const url = URL.parse(value.trim()) ?? URL.parse(`https://${value.trim()}`);
  const valid = !!value.trim() && !!url && /^https?:$/.test(url.protocol) && url.hostname.includes(".");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !url) return;
    setState("busy");
    try {
      await save(url.href);
      setState("saved");
      setValue("");
      setTimeout(() => setState("idle"), 2200);
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <form onSubmit={submit} className="border-t px-4 py-3">
      <label className={cn(FIELD, "flex h-9 items-center gap-2 bg-muted/60 px-2.5 focus-within:bg-background")}>
        {state === "saved" ? <CheckIcon className="size-4 shrink-0 animate-pop text-success" strokeWidth={3} /> : <LinkIcon className="size-4 shrink-0 text-muted-foreground" />}
        <input
          ref={input}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (state !== "busy") setState("idle");
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text").trim();
            // A pasted link saves at once; typing one waits for Enter.
            if (pasted && pasted !== current) setTimeout(() => input.current?.form?.requestSubmit(), 0);
          }}
          placeholder={state === "saved" ? "Saved. Paste another link" : "Paste a link to save it"}
          aria-label="Link to save"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/80"
        />
        {valid && (
          <Button type="submit" size="sm" busy={state === "busy"} aria-label="Save link" className="-me-1 h-6 animate-pop rounded-md px-2">
            {state !== "busy" && <ArrowRightIcon className="size-3.5!" />}
          </Button>
        )}
      </label>
      {typeof state === "object" && <p className="mt-1.5 text-[12px] text-destructive-foreground">{state.error}</p>}
    </form>
  );
}

function Unreachable({ problem, onRetry }: { problem: "down" | "unpaired"; onRetry(): Promise<void> }) {
  const [server, setServer] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => void address().then(setServer), []);
  if (problem === "unpaired")
    return (
      <div className="flex animate-rise flex-col items-start gap-3 p-4">
        <div className="grid size-9 place-items-center rounded-[10px] bg-brand/10 text-brand"><PlugZapIcon className="size-[18px]" /></div>
        <div>
          <div className="font-medium text-[14px]">Connect this browser</div>
          <p className="mt-1 text-[12.5px] text-muted-foreground leading-relaxed">Bookmarkio needs a one-time code to trust this browser. It takes a few seconds.</p>
        </div>
        <Button onClick={() => openSettings("#welcome")}>Connect <ArrowRightIcon /></Button>
      </div>
    );
  return (
    <form
      className="flex animate-rise flex-col gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const next = server.trim().replace(/\/+$/, "");
        if (await reach(next).catch(() => false)) await browser.storage.local.set({ server: next });
        await onRetry();
        setBusy(false);
      }}
    >
      <div className="flex items-center gap-3">
        <div className="grid size-9 place-items-center rounded-[10px] bg-warning/12 text-warning-foreground"><PlugZapIcon className="size-[18px]" /></div>
        <div>
          <div className="font-medium text-[14px]">Bookmarkio isn't reachable</div>
          <p className="text-[12.5px] text-muted-foreground">Open the app, then try again.</p>
        </div>
      </div>
      <div className="flex gap-2">
        <input aria-label="Server address" className={cn(FIELD, "h-9 text-[13px]")} value={server} onChange={(e) => setServer(e.target.value)} />
        <Button busy={busy} autoFocus>Retry</Button>
      </div>
    </form>
  );
}

/** What capture is doing on this site, with the one action that would change it. */
function CaptureStrip({ status, tab }: { status: Status; tab: Tab }) {
  const { capture, catalog } = status;
  const plugin = pluginForUrl(tab.url, catalog, capture);
  const instance = useInstanceOffer(tab, catalog, !plugin);
  const shown = plugin ?? instance?.plugin;
  const feeds = plugin ? listOf(plugin.feeds.map((f) => f.name.toLowerCase())) : "";

  let row: { tone: "ok" | "warn" | "off" | "busy"; text: string; action?: { label: string; run(): void } } | undefined;
  if (plugin && capture.on && capture.plugins[plugin.id]?.on) {
    if (status.userScripts !== "on") row = { tone: "warn", text: "Allow user scripts to start backing up", action: { label: "Fix", run: () => openSettings("#scripts") } };
    else if (status.missingSites.includes(plugin.id)) row = { tone: "warn", text: `Bookmarkio can't see ${plugin.name} yet`, action: { label: "Allow", run: () => void turnOn(plugin, capture) } };
    else if (capture.paused) row = { tone: "off", text: "Capture is paused", action: { label: "Resume", run: () => void updateCapture((c) => ({ ...c, paused: false })) } };
    else if (status.running.includes(plugin.id)) row = { tone: "ok", text: `Backing up your ${plugin.name} ${feeds}` };
    else row = { tone: "busy", text: `Starting ${plugin.name} capture`, action: { label: "Reload tab", run: () => void browser.tabs.reload(tab.id!) } };
  } else if (plugin) {
    const text = `Back up your ${plugin.name} ${feeds} as you browse`;
    row = status.setupDone || capture.on
      ? { tone: "off", text, action: { label: "Turn on", run: () => void turnOn(plugin, capture).then((ok) => ok && status.userScripts !== "on" && openSettings("#scripts")) } }
      : { tone: "off", text, action: { label: "Set up", run: () => openSettings("#welcome") } };
  } else if (instance) {
    row = { tone: "off", text: `Capture ${instance.plugin.name} on ${new URL(instance.origin).host}?`, action: { label: "Add", run: () => void addInstance(instance.plugin, instance.origin) } };
  } else if (!status.setupDone && !capture.on && catalog.length) {
    row = { tone: "off", text: `Back up what you save on ${listOf(catalog.slice(0, 3).map((p) => p.name))} automatically`, action: { label: "Set up", run: () => openSettings("#welcome") } };
  }

  const waiting = status.queued > 0 && capture.on;
  if (!row && !waiting) return null;
  return (
    <footer className="flex flex-col gap-1.5 border-t bg-muted/50 px-4 py-2.5">
      {row && (
        <div className="flex min-h-7 items-center gap-2.5">
          {shown ? (
            <PlatformMark id={shown.id} name={shown.name} site={shown.matches[0]} className="size-6 rounded-md [&_svg]:size-3.5" />
          ) : (
            <span className="grid size-6 place-items-center rounded-md border bg-card"><RadioIcon className="size-3.5 text-muted-foreground" /></span>
          )}
          <span className="min-w-0 flex-1 text-[12.5px] leading-snug">{row.text}</span>
          {row.action ? (
            <Button size="sm" variant={row.tone === "warn" ? "primary" : "secondary"} onClick={row.action.run}>{row.action.label}</Button>
          ) : (
            <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <Dot tone={row.tone} />
              <button aria-label="Pause capture" title="Pause capture" onClick={() => void updateCapture((c) => ({ ...c, paused: true }))} className="grid size-6 place-items-center rounded-md hover:bg-accent hover:text-foreground">
                <PauseIcon className="size-3.5" />
              </button>
            </span>
          )}
        </div>
      )}
      {waiting && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          {status.connection === "ok" ? <Dot tone="busy" /> : <ShieldAlertIcon className="size-3.5 text-warning-foreground" />}
          {plural(status.queued, "save")} waiting to send{status.connection !== "ok" && " until Bookmarkio is reachable"}
        </div>
      )}
    </footer>
  );
}

/** On a page a self-hosted platform's detect selectors match (a Mastodon server, say), offer to capture there. */
function useInstanceOffer(tab: Tab, catalog: CatalogPlugin[], look: boolean) {
  const [offer, setOffer] = useState<{ plugin: CatalogPlugin; origin: string }>();
  useEffect(() => {
    const candidates = catalog.filter((p) => p.instances?.detect?.length);
    if (!look || !tab.id || !tab.url || !/^https:/.test(tab.url) || !candidates.length) return;
    const origin = new URL(tab.url).origin;
    void browser.scripting
      .executeScript({
        target: { tabId: tab.id },
        args: [candidates.map((p) => p.instances!.detect!)],
        func: (lists: { selector: string; attr?: string; startsWith?: string }[][]) =>
          lists.map((detect) => detect.some((d) => {
            const el = document.querySelector(d.selector);
            if (!el) return false;
            const value = d.attr ? el.getAttribute(d.attr) ?? "" : el.textContent ?? "";
            return !d.startsWith || value.startsWith(d.startsWith);
          })),
      })
      .then(([r]) => {
        const hit = (r?.result as boolean[] | undefined)?.findIndex(Boolean) ?? -1;
        if (hit >= 0) setOffer({ plugin: candidates[hit]!, origin });
      }, () => {});
  }, [tab.id, tab.url, catalog.length, look]);
  return offer;
}
