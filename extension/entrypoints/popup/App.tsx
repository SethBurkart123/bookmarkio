import { ArrowRightIcon, CheckIcon, LinkIcon, LoaderCircleIcon, PauseIcon, SettingsIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { addInstance, turnOn } from "../../lib/actions";
import { api, appendHighlight, lookup, parseUrl, save, type Bookmark, type Facets } from "../../lib/api";
import { pluginForUrl, updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, cn, FIELD, Mark, PlatformMark, say, SiteMark } from "../../components/ui";

type Tab = Browser.tabs.Tab;

const openSettings = (hash = "") => {
  void browser.tabs.create({ url: browser.runtime.getURL(`/options.html${hash}`) });
  window.close();
};

const hostOf = (url?: string) => (url ? URL.parse(url)?.host.replace(/^www\./, "") : undefined);

export function App() {
  const [tab, setTab] = useState<Tab>();
  const [facets, setFacets] = useState<Facets>();
  const [stored, setStored] = useState<Bookmark>();
  const [tags, setTags] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [highlight, setHighlight] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [status] = useStatus(4000);
  const saveable = /^https?:/.test(tab?.url ?? "");

  async function load() {
    const [current] = await browser.tabs.query({ active: true, currentWindow: true });
    setTab(current);
    const web = /^https?:/.test(current?.url ?? "");
    const [f, b] = await Promise.all([api<Facets>("/api/facets"), web ? lookup(current!.url!) : undefined]).catch(() => []);
    setFacets(f);
    if (b) {
      setStored(b);
      setTags(b.tags);
      setNote(b.note ?? "");
    }
    // Text selected on the page becomes a highlight; pages scripts cannot reach (chrome://, the store) have none.
    const [selected] = web && current?.id
      ? await browser.scripting.executeScript({ target: { tabId: current.id }, func: () => getSelection()?.toString() ?? "" }).catch(() => [])
      : [];
    const text = String(selected?.result ?? "").trim();
    if (text) {
      setHighlight(text);
      setDirty(true);
    }
  }

  // Bookmarkio started while the popup was open: load what it couldn't before.
  useEffect(() => {
    if (status?.connection === "ok" && !facets) void load();
  }, [status?.connection]);

  useEffect(() => {
    void load();
    const close = (e: globalThis.KeyboardEvent) => e.key === "Escape" && window.close();
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, []);

  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  function onTagKey(e: KeyboardEvent<HTMLInputElement>) {
    const name = draft.trim();
    if ((e.key === "Enter" || e.key === ",") && name) {
      e.preventDefault();
      if (!tags.includes(name)) edit(setTags)([...tags, name]);
      setDraft("");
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
    } catch (err) {
      setError(say(err));
    } finally {
      setSaving(false);
    }
  }

  // Unreachable or unpaired: the background already knows which, so the popup only points to where it's fixed.
  const problem = status && status.connection !== "ok" && !facets ? status.connection : undefined;

  return (
    <div className="flex flex-col text-sm">
      <header className="flex h-12 items-center gap-2 border-b px-4">
        <Mark className="size-4" />
        <span className="flex-1 font-semibold">Bookmarkio</span>
        <button aria-label="Settings" onClick={() => openSettings()} className="-me-2 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
          <SettingsIcon className="size-4" />
        </button>
      </header>

      {problem ? (
        problem === "unpaired" ? (
          <div className="flex items-center gap-3 p-4">
            <p className="flex-1">Pair this browser with Bookmarkio to start saving.</p>
            <Button onClick={() => openSettings("#welcome")}>Pair</Button>
          </div>
        ) : (
          <p className="flex items-center gap-3 p-4">
            <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" /> Waiting for Bookmarkio to open
          </p>
        )
      ) : !tab || !facets ? (
        <div className="h-[251px]" />
      ) : (
        <>
          <form
            className="flex animate-rise flex-col gap-3 p-4"
            onSubmit={submit}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && void submit(e)}
          >
            <PageCard tab={tab} />
            {saveable ? (
              <>
                <TagField tags={tags} saved={stored?.tags} draft={draft} facets={facets} setDraft={setDraft} onKey={onTagKey} remove={(t) => edit(setTags)(tags.filter((x) => x !== t))} />
                {highlight && (
                  <blockquote className="relative animate-rise border-foreground border-s-[3px] ps-3.5 pe-8">
                    <p className="line-clamp-4 whitespace-pre-line">{highlight}</p>
                    <button type="button" aria-label="Drop highlight" onClick={() => setHighlight("")} className="absolute end-0 -top-1 grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
                      <XIcon className="size-3.5" />
                    </button>
                  </blockquote>
                )}
                <textarea
                  placeholder="Note"
                  rows={2}
                  className={cn(FIELD, "resize-none py-2")}
                  value={note}
                  onChange={(e) => edit(setNote)(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && void submit(e)}
                />
                {error && <p className="text-destructive-foreground">{error}</p>}
                {stored && !dirty ? (
                  <Button type="submit" variant="done" size="lg" disabled className="w-full">
                    <CheckIcon className="animate-pop" strokeWidth={3} /> Saved
                  </Button>
                ) : (
                  <Button type="submit" size="lg" busy={saving} className="w-full">{stored ? "Save changes" : "Save"}</Button>
                )}
              </>
            ) : (
              <p className="text-muted-foreground">This page can't be saved.</p>
            )}
          </form>
          <PasteLink current={tab.url} />
        </>
      )}

      {status && tab && <CaptureStrip status={status} tab={tab} />}
    </div>
  );
}

function PageCard({ tab }: { tab: Tab }) {
  const host = hostOf(tab.url);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <SiteMark host={host} name={host ?? "?"} favicon={tab.favIconUrl} />
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 font-medium leading-snug">{tab.title || host}</div>
        <div className="truncate text-muted-foreground">{host}</div>
      </div>
    </div>
  );
}

function TagField({ tags, saved = [], draft, facets, setDraft, onKey, remove }: {
  tags: string[]; saved?: string[]; draft: string; facets: Facets; setDraft(v: string): void; onKey(e: KeyboardEvent<HTMLInputElement>): void; remove(t: string): void;
}) {
  const colors = new Map(facets.tags.map((t) => [t.name, t.color]));
  return (
    // py-1.5 around h-6 chips: the chips' 6px radius plus 6px of padding is the field's 12px.
    <label className={cn(FIELD, "flex max-h-24 min-h-9 flex-wrap items-center gap-1 overflow-y-auto px-1.5 py-1.5")}>
      {tags.map((t) => (
        <span
          key={t}
          style={{ "--tag": colors.get(t) ? `var(--tag-${colors.get(t)})` : "var(--color-neutral-500)" } as CSSProperties}
          className={cn("inline-flex h-6 max-w-full items-center rounded-md bg-[color-mix(in_oklab,var(--tag)_14%,transparent)] ps-2 font-medium text-[color-mix(in_oklab,var(--tag)_62%,black)] dark:text-[color-mix(in_oklab,var(--tag)_55%,white)]", !saved.includes(t) && "animate-pop")}
        >
          <span className="truncate">{t}</span>
          <button type="button" tabIndex={-1} aria-label={`Remove ${t}`} onClick={() => remove(t)} className="grid size-6 place-items-center opacity-60 hover:opacity-100">
            <XIcon className="size-3.5" />
          </button>
        </span>
      ))}
      <input
        autoFocus
        list="tags"
        placeholder={tags.length ? "" : "Tags"}
        className="h-6 min-w-16 flex-1 bg-transparent px-1.5 outline-none placeholder:text-muted-foreground"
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

function PasteLink({ current }: { current?: string }) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "saved" | { error: string }>("idle");
  const input = useRef<HTMLInputElement>(null);
  const url = parseUrl(value);
  const valid = !!value.trim() && !!url && /^https?:$/.test(url.protocol) && url.hostname.includes(".");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !url) return;
    setState("busy");
    try {
      await save(url.href);
      setState("saved");
      setValue("");
      setTimeout(() => setState("idle"), 2000);
    } catch (err) {
      setState({ error: say(err) });
    }
  }

  return (
    <form onSubmit={submit} className="border-t p-4">
      {/* The 6px button sits 6px inside the 12px field. */}
      <label className={cn(FIELD, "flex h-9 items-center gap-2 pe-1.5")}>
        {state === "saved" ? <CheckIcon className="size-4 shrink-0 animate-pop text-success" strokeWidth={3} /> : <LinkIcon className="size-4 shrink-0 text-muted-foreground" />}
        <input
          ref={input}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (state !== "busy") setState("idle");
          }}
          onPaste={(e) => {
            // A pasted link saves at once; a typed one waits for Enter.
            const pasted = e.clipboardData.getData("text").trim();
            if (pasted && pasted !== current) setTimeout(() => input.current?.form?.requestSubmit(), 0);
          }}
          placeholder={state === "saved" ? "Saved" : "Paste a link to save"}
          aria-label="Link to save"
          className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
        {valid && (
          <Button type="submit" size="sm" busy={state === "busy"} aria-label="Save link" className="h-6 animate-pop rounded-md px-1.5">
            {state !== "busy" && <ArrowRightIcon />}
          </Button>
        )}
      </label>
      {typeof state === "object" && <p className="mt-2 text-destructive-foreground">{state.error}</p>}
    </form>
  );
}

/** What capture is doing on this site, with the one action that would change it. */
function CaptureStrip({ status, tab }: { status: Status; tab: Tab }) {
  const { capture, catalog } = status;
  const plugin = pluginForUrl(tab.url, catalog, capture);
  const instance = useInstanceOffer(tab, catalog, !plugin);

  let row: { text: string; action?: { label: string; run(): void } } | undefined;
  if (plugin && capture.on && capture.plugins[plugin.id]?.on) {
    if (status.userScripts !== "on") row = { text: "Allow user scripts to start backing up", action: { label: "Fix", run: () => openSettings("#scripts") } };
    else if (status.missingSites.includes(plugin.id)) row = { text: `Allow Bookmarkio on ${plugin.name}`, action: { label: "Allow", run: () => void turnOn(plugin, capture) } };
    else if (capture.paused) row = { text: "Capture is paused", action: { label: "Resume", run: () => void updateCapture((c) => ({ ...c, paused: false })) } };
    else if (status.running.includes(plugin.id)) row = { text: `Backing up ${plugin.name}` };
    else row = { text: `Reload to start backing up ${plugin.name}`, action: { label: "Reload", run: () => void browser.tabs.reload(tab.id!) } };
  } else if (plugin) {
    const text = `Back up ${plugin.name} as you browse`;
    row = status.setupDone || capture.on
      ? { text, action: { label: "Turn on", run: () => void turnOn(plugin, capture).then((ok) => ok && status.userScripts !== "on" && openSettings("#scripts")) } }
      : { text, action: { label: "Set up", run: () => openSettings("#welcome") } };
  } else if (instance) {
    row = { text: `Back up ${instance.plugin.name} on ${hostOf(instance.origin)}`, action: { label: "Add", run: () => void addInstance(instance.plugin, instance.origin) } };
  }

  const waiting = capture.on && status.queued > 0;
  if (!row && !waiting) return null;
  const shown = plugin ?? instance?.plugin;
  return (
    <footer className="flex flex-col gap-2 border-t bg-muted px-4 py-3">
      {row && (
        <div className="flex items-center gap-3">
          {shown && <PlatformMark plugin={shown} />}
          <span className="min-w-0 flex-1">{row.text}</span>
          {row.action ? (
            <Button size="sm" variant="secondary" onClick={row.action.run}>{row.action.label}</Button>
          ) : (
            <button aria-label="Pause capture" title="Pause capture" onClick={() => void updateCapture((c) => ({ ...c, paused: true }))} className="-me-1 grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
              <PauseIcon className="size-4" />
            </button>
          )}
        </div>
      )}
      {waiting && (
        <p className="text-muted-foreground">
          {status.queued === 1 ? "1 save" : `${status.queued} saves`} waiting to send{status.connection !== "ok" && " when Bookmarkio is reachable"}
        </p>
      )}
    </footer>
  );
}

/** On a page a self-hosted platform's detect selectors match (a Mastodon server, say), offer to capture there. */
function useInstanceOffer(tab: Tab, catalog: CatalogPlugin[], look: boolean) {
  const [offer, setOffer] = useState<{ plugin: CatalogPlugin; origin: string }>();
  useEffect(() => {
    const candidates = catalog.filter((p) => p.instances?.detect?.length);
    if (!look || !tab.id || !tab.url?.startsWith("https:") || !candidates.length) return;
    void browser.scripting
      .executeScript({
        target: { tabId: tab.id },
        args: [candidates.map((p) => p.instances!.detect!)],
        func: (lists: { selector: string; attr?: string; startsWith?: string }[][]) =>
          lists.map((detect) => detect.some((d) => {
            const el = document.querySelector(d.selector);
            const value = el && (d.attr ? el.getAttribute(d.attr) ?? "" : el.textContent ?? "");
            return value !== null && (!d.startsWith || value.startsWith(d.startsWith));
          })),
      })
      .then(([r]) => {
        const hit = (r?.result as boolean[] | undefined)?.indexOf(true) ?? -1;
        if (hit >= 0) setOffer({ plugin: candidates[hit]!, origin: new URL(tab.url!).origin });
      }, () => {});
  }, [tab.id, tab.url, catalog.length, look]);
  return offer;
}
