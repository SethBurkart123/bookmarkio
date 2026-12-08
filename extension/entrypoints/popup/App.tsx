import { CheckIcon, FolderIcon, LibraryIcon, PlugZapIcon, XIcon } from "lucide-react";
import { useEffect, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { address, api, appendHighlight, save, type Bookmark, type Collection, type Facets } from "../../api";

const ADDED = "Added"; // where every hand-added link lands already, so it is no suggestion
const FIELD = "w-full rounded-lg border border-input bg-background px-2.5 outline-none placeholder:text-muted-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20";

export function App() {
  const [tab, setTab] = useState<Browser.tabs.Tab>();
  const [facets, setFacets] = useState<Facets>();
  const [stored, setStored] = useState<Bookmark>();
  const [down, setDown] = useState(false);
  const [server, setServer] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [collection, setCollection] = useState("");
  const [custom, setCustom] = useState<Collection[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [highlight, setHighlight] = useState("");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string>();

  async function load() {
    const [current] = await browser.tabs.query({ active: true, currentWindow: true });
    setTab(current);
    setServer(await address());
    const url = new URL(current?.url ?? "about:blank");
    url.hash = "";
    try {
      const [f, [b], c] = await Promise.all([
        api<Facets>("/api/facets"),
        api<Bookmark[]>(`/api/bookmarks?limit=1&url=${encodeURIComponent(url.href)}`),
        api<Collection[]>("/api/collections").catch(() => []),
      ]);
      setFacets(f);
      setCustom(c);
      setDown(false);
      if (b) {
        setStored(b);
        setTags(b.tags);
        setNote(b.note ?? "");
        setMembers(b.customCollections ?? []);
      }
    } catch {
      setDown(true);
    }
    // Text selected on the page becomes a highlight; pages scripts cannot reach (chrome://, the store) have none.
    const [selected] = current?.id ? await browser.scripting.executeScript({ target: { tabId: current.id }, func: () => getSelection()?.toString() ?? "" }).catch(() => []) : [];
    const text = String(selected?.result ?? "").trim();
    if (text) {
      setHighlight(text);
      setDirty(true);
    }
  }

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

  async function submit(e: FormEvent) {
    e.preventDefault();
    const all = draft.trim() && !tags.includes(draft.trim()) ? [...tags, draft.trim()] : tags;
    try {
      const b = stored
        ? await api<Bookmark>(`/api/bookmarks/${encodeURIComponent(stored.id)}`, {
            method: "PATCH", // differences only, so another writer's tags and note survive
            body: { addTags: all.filter((t) => !stored.tags.includes(t)), removeTags: stored.tags.filter((t) => !all.includes(t)), ...(note !== (stored.note ?? "") && { note, expectedNote: stored.note ?? "" }) },
          })
        : await save(tab!.url!, { tags: all, note: note || undefined, collections: collection.trim() ? [collection.trim()] : undefined });
      // Only what was toggled here, so memberships changed elsewhere meanwhile survive.
      const before = stored?.customCollections ?? [];
      const added = members.filter((id) => !before.includes(id));
      const removed = before.filter((id) => !members.includes(id));
      for (const id of added) await api("/api/bookmarks/bulk", { method: "POST", body: { ids: [b.id], addCollection: id } });
      for (const id of removed) await api("/api/bookmarks/bulk", { method: "POST", body: { ids: [b.id], removeCollection: id } });
      b.customCollections = [...new Set([...(b.customCollections ?? []), ...added])].filter((id) => !removed.includes(id));
      setMembers(b.customCollections);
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
    }
  }

  if (down)
    return (
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          await browser.storage.local.set({ server: server.replace(/\/+$/, "") });
          await load();
        }}
      >
        <div className="flex items-center gap-2 font-medium">
          <PlugZapIcon className="size-4 text-muted-foreground" />
          Bookmarkio is not running
        </div>
        <div className="flex gap-2">
          <input aria-label="Server address" className={`${FIELD} h-8`} value={server} onChange={(e) => setServer(e.target.value)} />
          <button className="h-8 shrink-0 rounded-lg bg-primary px-3 font-medium text-primary-foreground" autoFocus>
            Retry
          </button>
        </div>
      </form>
    );

  if (!tab || !facets) return <div className="h-48" />;

  const colors = new Map(facets.tags.map((t) => [t.name, t.color]));
  const collections = facets.plugins.find((p) => p.id === "web")?.collections.map((c) => c.name).filter((c) => c !== ADDED) ?? [];
  const saved = stored && !dirty;

  return (
    <form className="flex flex-col gap-3 p-4" onSubmit={submit}>
      <div className="flex min-w-0 items-center gap-3">
        {tab.favIconUrl ? <img src={tab.favIconUrl} alt="" className="size-5 shrink-0 rounded" /> : <div className="size-5 shrink-0 rounded bg-accent" />}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{tab.title}</div>
          <div className="truncate text-muted-foreground text-xs">{tab.url && new URL(tab.url).host}</div>
        </div>
        {stored && <CheckIcon aria-label="Saved" className="size-4 shrink-0 text-success" strokeWidth={3} />}
      </div>

      <label className={`${FIELD} flex min-h-9 flex-wrap items-center gap-1.5 py-1`}>
        {tags.map((t) => (
          <span
            key={t}
            style={{ "--tag": colors.get(t) ? `var(--tag-${colors.get(t)})` : "var(--color-neutral-500)" } as CSSProperties}
            className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-[color-mix(in_oklab,var(--tag)_36%,transparent)] bg-[color-mix(in_oklab,var(--tag)_14%,transparent)] ps-2.5 pe-1 font-medium text-[13px] text-[color-mix(in_oklab,var(--tag)_62%,black)] dark:text-[color-mix(in_oklab,var(--tag)_50%,white)]"
          >
            <span className="truncate">{t}</span>
            <button type="button" tabIndex={-1} aria-label={`Remove ${t}`} onClick={() => edit(setTags)(tags.filter((x) => x !== t))} className="grid size-5 place-items-center rounded-full opacity-70 hover:opacity-100">
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
        <input
          autoFocus
          list="tags"
          placeholder={tags.length ? "" : "Tags"}
          className="h-7 min-w-16 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onTagKey}
        />
        <datalist id="tags">
          {facets.tags.filter((t) => !tags.includes(t.name)).map((t) => <option key={t.name} value={t.name} />)}
        </datalist>
      </label>

      {!stored && (
        <label className={`${FIELD} flex h-9 items-center gap-2`}>
          <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
          <input list="collections" placeholder="Collection" className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" value={collection} onChange={(e) => edit(setCollection)(e.target.value)} />
          <datalist id="collections">
            {collections.map((c) => <option key={c} value={c} />)}
          </datalist>
        </label>
      )}

      {stored && custom.length > 0 && (
        <div role="group" aria-label="Collections" className="flex flex-wrap items-center gap-1.5">
          <LibraryIcon className="size-4 shrink-0 text-muted-foreground" />
          {custom.map((c) => {
            const on = members.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => edit(setMembers)(on ? members.filter((id) => id !== c.id) : [...members, c.id])}
                className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border px-2.5 font-medium text-[13px] text-muted-foreground aria-pressed:border-primary/40 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
              >
                {on && <CheckIcon className="size-3" strokeWidth={3} />}
                <span className="truncate">{c.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {highlight && (
        <blockquote className="relative rounded-lg border-primary/40 border-s-2 bg-accent/50 py-2 ps-3 pe-8 text-[13px]">
          <p className="line-clamp-4 whitespace-pre-line">{highlight}</p>
          <button type="button" aria-label="Drop highlight" onClick={() => setHighlight("")} className="absolute end-1.5 top-1.5 grid size-5 place-items-center rounded-full opacity-60 hover:opacity-100">
            <XIcon className="size-3" />
          </button>
        </blockquote>
      )}

      <textarea placeholder="Note" rows={2} className={`${FIELD} resize-none py-2`} value={note} onChange={(e) => edit(setNote)(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && submit(e)} />

      {error && <div className="text-destructive-foreground text-xs">{error}</div>}

      <button disabled={saved} className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary font-medium text-primary-foreground disabled:bg-success/15 disabled:text-success">
        {saved ? <CheckIcon className="size-4" strokeWidth={3} /> : "Save"}
      </button>
    </form>
  );
}
