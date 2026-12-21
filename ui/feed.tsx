import { AppWindowIcon, ArrowUpIcon, ArrowUpRightIcon, BookOpenIcon, FileUpIcon, LinkIcon, NotebookPenIcon, PlugIcon, SearchIcon, TagIcon } from "lucide-react";
import { memo, useCallback, useEffect, useContext, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { Account, Api, Bookmark, BulkEdit, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api, totals } from "./api.ts";
import { Actions, applyEdit, rowId } from "./bulk.tsx";
import { typing } from "./keys.ts";
import { useAction, useCaps } from "./shortcuts.ts";
import { Detail, IconButton } from "./detail.tsx";
import { importBookmarks } from "./integrations.tsx";
import { PlatformIcon } from "./filters.tsx";
import { BookmarkGrid } from "./grid.tsx";
import { endsWithMetrics, PluginView } from "./plugin-view.tsx";
import { runtime } from "./runtime.ts";
import { FilterBar } from "./filterbar.tsx";
import { SortChip, useSort } from "./sort.tsx";
import { BookmarkTable } from "./table.tsx";
import type { View } from "./topbar.tsx";
import { leave, librarySort, navigate, useNav } from "./url.ts";
import { TagPicker, TagPill, type Tag } from "./tags.tsx";
import { Button } from "@/components/fluid/button";
import { DataTableFilterChips } from "@/components/fluid/data-table";
import { Card } from "@/components/fluid/card";
import { Checkbox } from "@/components/fluid/checkbox";
import { DropdownContent, DropdownMenu, DropdownSeparator, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { KeyCaps } from "@/lib/key-cap";
import { TooltipGroup } from "@/components/fluid/tooltip";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

const PAGE = 50;
const MATCHES = 200; // the server ranks at most this many search results, so they load in one request
const ESTIMATE = 240; // px, a row's height until it has been measured
const OVERSCAN = 1200; // px rendered, and loaded, beyond the viewport
// Clicks on these inside a row do their own thing instead of opening the post.
const INTERACTIVE = "a, button, [role=checkbox], details, video, audio, input, textarea, select, label";
const STEPS: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
const number = new Intl.NumberFormat();

/** scope is a plugin id or "<plugin id>/<collection>"; several values mean any of the scopes and every tag. */
export type Filter = { scope?: string | string[]; tag?: string | string[]; author?: string; status?: "inbox" | "archive" };
type Query = Omit<Api["GET /api/bookmarks"]["query"], "offset" | "limit">;
/** Unset is the server's order: newest saved first, or best match first while searching. */
export type Sort = Pick<Query, "sort" | "dir">;
export type Plugin = { id: string; name: string; loginUrl?: string; site?: string; canFetch?: boolean; canRefreshPublic?: boolean; full?: string[]; browser?: boolean; available?: boolean };
type Props = {
  plugins: Plugin[];
  accounts: Account[];
  filter: Filter;
  onFilter(filter: Filter): void;
  facets?: Facets;
  refresh: number;
  view: View;
  onAdd(): void;
};
export type Reach = "note" | "tags";

const row = (id?: string) => (id ? document.querySelector<HTMLElement>(`article[data-id="${CSS.escape(id)}"], tr[data-row-id="${CSS.escape(id)}"]`) : null);

/** The library: a column of posts with the opened one sliding in beside it (a sheet on narrow windows). */
export function Feed({ plugins, accounts, filter, onFilter, facets, refresh, view, onAdd }: Props) {
  // The search, the open post and the sort live in the address; a new filter or search closes the post there.
  const nav = useNav();
  const { q, post: selected } = nav;
  const sort = librarySort(nav);
  const [reach, setReach] = useState<Reach>();
  const [edits, setEdits] = useState<Record<string, Bookmark>>({});
  const wide = useMediaQuery("(min-width: 1100px)");
  const pane = useRef<HTMLElement>(null);
  const focusPane = useRef(false);
  // Removing an account removes its posts, so the list starts over.
  const t = useTimeline({ q, ...filter, ...sort }, accounts.map((a) => a.id).join(), refresh);
  const tags = facets?.tags ?? [];
  const marks = useMemo(() => Object.fromEntries(tags.map((t) => [t.name, t])), [facets]);
  // Posts picked for the selection bar: a row's box, X, or ⌘/Ctrl/Shift-click on a grid tile toggles one.
  const [picked, setPicked] = useState(new Set<string>());
  useEffect(() => setPicked(new Set()), [t.key]);
  const pick = useCallback(
    (id: string) =>
      setPicked((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );
  const get = (id: string) => {
    const b = t.items.find((b) => b.id === id);
    return b && { ...b, ...edits[id] };
  };

  const click = (id: string, to?: Reach) => {
    navigate({ post: id });
    setReach(to);
  };
  const close = () => {
    leave({ post: undefined });
    // The table's pane covers the rows, so closing it hands focus back to the row it showed.
    if (view === "table") row(selected)?.focus({ preventScroll: true });
  };
  // Saves from a row or the pane, so both show the post's latest tags and note.
  const saved = (b: Bookmark) => setEdits((all) => ({ ...all, [b.id]: b }));
  const retag = useCallback((id: string, tags: string[]) => void api("PATCH /api/bookmarks/:id", { id, body: { tags } }).then(saved), []);

  // The top bar opens posts here, since this view owns that state, and shows the count it reports back.
  useEffect(() => {
    const open = (e: Event) => click((e as CustomEvent<string>).detail);
    addEventListener("bookmarkest:open-post", open);
    return () => removeEventListener("bookmarkest:open-post", open);
  }, [wide]);
  useEffect(() => {
    dispatchEvent(new CustomEvent("bookmarkest:results", { detail: { query: q, count: t.total ?? t.items.length, loading: t.loading } }));
  }, [q, t.total, t.items.length, t.loading]);

  // Edits from anywhere (a row's menu, the selection bar, the pane) show on the rows; a post they take out of this view leaves it.
  useEffect(() => {
    const onEdit = (event: Event) => {
      const e = (event as CustomEvent<BulkEdit>).detail;
      setEdits((all) => {
        const next = { ...all };
        for (const b of t.items) if (e.ids.includes(b.id)) next[b.id] = applyEdit({ ...b, ...all[b.id] }, e);
        return next;
      });
      const leaves =
        e.delete ||
        (filter.status && e.archived !== undefined && e.archived !== (filter.status === "archive")) ||
        e.removeTags?.some((tag) => [filter.tag ?? []].flat().includes(tag));
      if (!leaves) return;
      t.drop(e.ids);
      setPicked(new Set());
      if (e.delete && selected && e.ids.includes(selected)) leave({ post: undefined });
    };
    addEventListener("bookmarkest:edit", onEdit);
    return () => removeEventListener("bookmarkest:edit", onEdit);
  }, [t.items, filter, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if ((e.metaKey || e.ctrlKey) && e.key === "a" && !e.altKey && !typing(e) && !pane.current?.contains(el)) {
        e.preventDefault();
        return setPicked(new Set(t.items.map((b) => b.id)));
      }
      if (e.metaKey || e.ctrlKey || e.altKey || (selected && !wide)) return; // the sheet handles its own Escape
      if (typing(e)) return e.key === "Escape" && !e.defaultPrevented && el.blur(); // an editor menu that took the Escape keeps the caret
      if (e.key === "Escape" && picked.size) {
        if (e.defaultPrevented || el.closest("[role=menu]")) return;
        setPicked(new Set());
      } else if (e.key === "Escape") {
        // From the pane too: the post closes and its row takes the keys back.
        if (pane.current?.contains(el)) row(selected)?.focus({ preventScroll: true }) ?? el.blur();
        leave({ post: undefined });
      } else if (e.key === "Enter") {
        const id = el === document.body ? selected : el.closest<HTMLElement>("article[data-id]")?.dataset.id;
        if (!id) return;
        navigate({ post: id });
        // The post already open takes focus now; another one once its pane mounts.
        if (wide && id === selected) pane.current?.focus();
        else if (wide) focusPane.current = true;
      } else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [selected, wide, picked, t.items]);
  const inBar = (list: string) => document.querySelector<HTMLElement>(`[aria-label="Selected posts"] [data-list="${list}"]`);
  const post = t.items.find((b) => b.id === selected);
  useAction("select", selected ? () => !document.activeElement?.closest("tr[data-row-id]") && pick(selected) : undefined); // a table row's X is the table's own
  useAction("tag", () => {
    if (picked.size) return inBar("Tag")?.click();
    const focused = document.activeElement?.closest<HTMLElement>("article[data-id], tr[data-row-id]");
    const id = focused?.dataset.rowId ?? focused?.dataset.id ?? selected;
    if (!id) return;
    const trigger = pane.current?.contains(document.activeElement) ? null : row(id)?.querySelector<HTMLElement>('[aria-label="Add tag"]');
    if (trigger) trigger.click();
    else click(id, "tags");
  });
  useAction("note", selected ? () => click(selected, "note") : undefined);
  useAction("open", post ? () => window.open(post.url, "_blank", "noreferrer") : undefined);
  // The pane stays mounted as the selection moves, so only the post inside it changes: back to its top. Enter's focus waits for a pane that is mounting.
  useEffect(() => {
    pane.current?.scrollTo({ top: 0 });
    if (focusPane.current) pane.current?.focus();
    focusPane.current = false;
  }, [selected]);

  const bar = useContext(FilterBar)!;
  const sorted = useSort().custom;
  const filtered = bar.getState().columnFilters.length > 0 && !bar.filtersHidden;
  const platform = (id: string) => plugins.find((p) => p.id === id) ?? { id, name: id };
  const syncing = accounts.find((a) => a.status === "syncing");
  const open = wide && !!selected;
  // The pane keeps its post while it slides out, then lets it go (a video would play on unseen).
  const [leaving, setLeaving] = useState(selected);
  useEffect(() => {
    if (selected) return setLeaving(selected);
    const timer = setTimeout(() => setLeaving(undefined), 200);
    return () => clearTimeout(timer);
  }, [selected]);
  const shown = selected ?? leaving;
  const List = { feed: Timeline, table: BookmarkTable, grid: BookmarkGrid }[view];
  const [away, setAway] = useState<HTMLElement>();
  useLayoutEffect(() => setAway(undefined), [view, t.key]);
  useEffect(() => {
    if (!away && t.pending) t.merge();
  }, [away, t.pending]);

  const detail = shown && (
    <Detail
      id={shown}
      refresh={refresh}
      tags={tags}
      platform={platform}
      reach={reach}
      onReached={() => setReach(undefined)}
      onClose={close}
      edit={edits[shown]}
      moments={t.items.find((b) => b.id === shown)?.moments}
      onSaved={saved}
    />
  );

  let end: ReactNode;
  if (t.failed) end = null;
  else if (!t.done)
    end = (
      <div className="reveal-items" aria-hidden>
        <SkeletonPost />
        <SkeletonVideo />
        <SkeletonPost />
      </div>
    );
  else if (t.items.length > 0) end = null;
  else if (syncing && !q) end = <Notice icon={<Spinner />} text={`Syncing ${platform(syncing.plugin).name}`} />;
  else if (q || Object.values(filter).some(Boolean))
    end = (
      <Notice icon={<SearchIcon />} text={q ? `No posts match “${q}”` : "No posts match"}>
        {Object.values(filter).some(Boolean) && (
          <Button variant="tertiary" size="compact" onClick={() => onFilter({})}>
            Clear filters
          </Button>
        )}
      </Notice>
    );
  else if (accounts.length === 0) end = <Welcome plugins={plugins} onAdd={onAdd} />;
  else end = <Notice icon={<BookOpenIcon />} text="Nothing here yet" />;

  return (
    <div className="@container relative flex h-full flex-col [--col:clamp(420px,100cqw-480px,680px)]">
      {t.failed && (
        <div role="alert" className="flex shrink-0 items-center justify-center gap-3 border-b px-3 py-2 text-sm text-muted-foreground">
          {t.failed === "more" ? "Couldn’t load more posts." : "Couldn’t load posts."}
          <Button size="compact" variant="secondary" onClick={t.retry}>Retry</Button>
        </div>
      )}
      {/* The chips sit under the post's pane, which slides over them and the list. The list never moves or resizes: opening a post only slides the pane in over the right. */}
      <div className={cn("flex shrink-0 items-center gap-2", (sorted || filtered) && "min-h-11 border-b px-3 py-1.5")}>
        {sorted && <SortChip />}
        {sorted && filtered && <span aria-hidden className="h-4 w-px shrink-0 bg-border" />}
        <DataTableFilterChips table={bar} size="compact" />
      </div>
      <Actions get={get} picked={picked} onPick={(ids) => setPicked(new Set(ids))} selected={selected} tags={tags}>
      <div
        className="relative min-h-0 flex-1"
        onScrollCapture={e => {
          const el = e.target as HTMLElement;
          if (el === e.currentTarget.firstElementChild || (view === "table" && el.matches("[data-slot=scroll-area-viewport]") && !pane.current?.contains(el)))
            setAway(el.scrollTop > 0 ? el : undefined);
        }}
        onClickCapture={(e) => {
          const id = rowId(e.target);
          if (view !== "grid" || !id || !(e.metaKey || e.ctrlKey || e.shiftKey) || (e.target as Element).closest("a[href]")) return;
          e.preventDefault();
          e.stopPropagation();
          getSelection()?.removeAllRanges(); // Shift-click also extends the text selection
          pick(id);
        }}
      >
        <List
          t={t}
          edits={edits}
          selected={selected}
          picked={picked}
          marks={marks}
          facets={facets}
          platform={new Set([filter.scope ?? []].flat().map((s) => s.split("/", 1)[0])).size === 1 ? undefined : platform}
          column={cn(
            "mx-auto max-w-170 min-[800px]:border-x",
            wide && "mx-0 w-(--col) max-w-none",
          )}
          onSelect={(id) => navigate({ post: id }, "replace")}
          onPick={pick}
          // A table row clicked again closes its post, since the pane covers the table rather than sitting beside it.
          onClick={(id, to) => (view === "table" && id === selected ? close() : click(id, to))}
          onTags={retag}
          onTag={(tag) => onFilter({ ...filter, tag })}
          sort={sort}
          onSort={(next) => navigate({ sort: next }, "replace")}
        >
          {end}
        </List>
        {away && t.pending && (
          <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
            <Button size="xs" variant="tertiary" leadingIcon={ArrowUpIcon} className="pointer-events-auto rounded-full bg-popover tabular-nums shadow-md" onClick={() => away.scrollTo({ top: 0 })}>
              {t.pending.count === PAGE ? `${PAGE}+` : t.pending.count} new
            </Button>
          </div>
        )}
        {wide && shown && (
          <aside
            ref={pane}
            inert={!open}
            tabIndex={-1}
            aria-label="Post"
            className={cn(
              "absolute inset-y-0 start-(--col) end-0 flex flex-col overflow-y-auto overscroll-contain outline-none [scrollbar-gutter:stable]",
              // A surface of its own that slides in over the list, which keeps its width.
              "z-20 border-s bg-popover shadow-[-12px_0_32px_-16px_rgb(0_0_0/0.35)] motion-safe:transition-[translate,visibility] motion-safe:duration-150 motion-safe:ease-out motion-safe:starting:[translate:100%_0]",
              !open && "invisible translate-x-full",
            )}
          >
            {detail}
          </aside>
        )}
      </div>
      </Actions>
      {!wide && (
        <Sheet
          open={!!selected}
          onOpenChange={(open) => {
            if (open) return;
            leave({ post: undefined });
            row(selected)?.focus();
          }}
        >
          <SheetPopup className="max-w-140 max-md:w-full max-md:max-w-none">
            <SheetTitle className="sr-only">Post</SheetTitle>
            <div key={shown} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-popover">{detail}</div>
          </SheetPopup>
        </Sheet>
      )}
    </div>
  );
}

function Notice({ icon, text, children }: { icon: ReactNode; text: string; children?: ReactNode }) {
  return (
    <Empty className="gap-4 md:py-12">
      <EmptyHeader>
        <EmptyMedia className="mb-4 grid size-9 place-items-center rounded-xl bg-surface-3 text-foreground shadow-surface-3 [&_svg]:size-4">
          {icon}
        </EmptyMedia>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {children}
    </Empty>
  );
}

const STARTERS = ["x", "youtube", "reddit"];

/** The empty library: one step to each way in. A connected platform opens in Settings, where its sign-in and first sync show. */
function Welcome({ plugins, onAdd }: { plugins: Plugin[]; onAdd(): void }) {
  const addKeys = useCaps("add-link");
  const [busy, setBusy] = useState<string>();
  const connect = (id: string) => {
    setBusy(id);
    api("POST /api/accounts", { body: { plugin: id } })
      .then(() => dispatchEvent(new CustomEvent("bookmarkest:settings", { detail: id })))
      .finally(() => setBusy(undefined));
  };
  const browsers = plugins.filter((p) => p.browser && p.available !== false);
  const file = useRef<HTMLInputElement>(null);
  const upload = (f?: File) => {
    if (!f) return;
    setBusy("file");
    void importBookmarks(f).finally(() => setBusy(undefined));
  };
  const row =(icon: ReactNode, label: string, end: ReactNode) => (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background [&_svg]:size-4">{icon}</span>
      <span className="flex-1 text-start font-medium text-sm">{label}</span>
      {end}
    </>
  );
  const ROW = "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-64";
  return (
    <Notice icon={<PlugIcon />} text="Bring in what you’ve saved">
      <Card className="w-full max-w-sm divide-y overflow-hidden rounded-xl border pb-0">
        {/* Hosted, there is no computer to read browsers from and platforms sync from the desktop app. */}
        {!runtime.hosted && (
          <>
            {/* The browsers found on this computer, then any browser's exported HTML file; with none found, straight to the file. */}
            <input ref={file} type="file" accept=".html,.htm" hidden onChange={(e) => {
                upload(e.target.files?.[0]);
                e.target.value = ""; // so choosing the same file again still fires
              }}
            />
            {browsers.length ? (
              <DropdownMenu>
                <DropdownTrigger render={<button type="button" className={ROW} disabled={!!busy} />}>
                  {row(<AppWindowIcon />, "Import browser bookmarks", (busy === "file" || browsers.some((b) => b.id === busy)) && <Spinner />)}
                </DropdownTrigger>
                <DropdownContent align="end" className="w-56">
                  {browsers.map((b, i) => (
                    <MenuItem key={b.id} index={i} leading={<PlatformIcon plugin={b} />} label={b.name} onSelect={() => connect(b.id)} />
                  ))}
                  <DropdownSeparator />
                  <MenuItem index={browsers.length} icon={FileUpIcon} label="Bookmarks file…" onSelect={() => file.current?.click()} />
                </DropdownContent>
              </DropdownMenu>
            ) : (
              <button type="button" className={ROW} disabled={!!busy} onClick={() => file.current?.click()}>
                {row(<AppWindowIcon />, "Import browser bookmarks", busy === "file" && <Spinner />)}
              </button>
            )}
            {STARTERS.flatMap((id) => plugins.find((p) => p.id === id) ?? []).map((p) => (
              <button key={p.id} type="button" className={ROW} disabled={!!busy} onClick={() => connect(p.id)}>
                {row(<PlatformIcon plugin={p} />, `Connect ${p.name}`, busy === p.id && <Spinner />)}
              </button>
            ))}
          </>
        )}
        <button type="button" className={ROW} onClick={onAdd}>
          {row(<LinkIcon />, "Add a link", <KeyCaps keys={addKeys} />)}
        </button>
      </Card>
    </Notice>
  );
}

type Found = Api["GET /api/bookmarks"]["out"];
type List = { key?: string; items: Found; total?: number; next: number; done: boolean; pending?: { page: Found; count: number } };

/** Hold a changed first page until the reader returns to the top. */
function useTimeline(query: Query, scope: string, refresh: number) {
  const key = JSON.stringify([query, scope]);
  const [list, setList] = useState<List>({ items: [], next: 0, done: false });
  type Operation = "reset" | "more" | "refresh";
  const request = useMemo(() => ({ busy: false, paused: false, refreshQueued: false }), [key]);
  const current = useRef(request);
  current.current = request;
  const [failure, setFailure] = useState<{ request: typeof request; operation: Operation }>();
  const failed = failure?.request === request ? failure.operation : undefined;

  async function load(operation: Operation) {
    if (request.paused || (operation === "more" && (list.done || list.key !== key))) return;
    if (request.busy) {
      if (operation === "refresh") request.refreshQueued = true;
      return;
    }
    request.busy = true;
    const limit = operation === "reset" && query.q ? MATCHES : PAGE;
    try {
      const page = await api("GET /api/bookmarks", { query: { ...query, offset: operation === "more" ? list.next : 0, limit } });
      if (current.current !== request) return;
      setList((prev) => {
        if (operation === "reset")
          return { key, items: page, total: totals.get(page), next: page.length, done: page.length < limit };
        if (prev.key !== key) return prev;
        const shown = new Set(prev.items.map((b) => b.id));
        if (operation === "refresh") {
          const count = page.filter(b => !shown.has(b.id)).length;
          return { ...prev, total: totals.get(page), pending: count ? { page, count } : undefined };
        }
        return { ...prev, items: [...prev.items, ...page.filter((b) => !shown.has(b.id))], next: prev.next + page.length, done: page.length < limit };
      });
      setFailure(undefined);
    } catch {
      if (current.current === request) {
        request.paused = true;
        setFailure({ request, operation });
      }
    } finally {
      request.busy = false;
      if (request.refreshQueued && current.current === request) {
        request.refreshQueued = false;
        void load("refresh");
      }
    }
  }

  useEffect(() => { void load("reset"); }, [key]);
  useEffect(() => { if (list.key === key) void load("refresh"); }, [refresh]);

  const merge = () => setList(prev => {
    if (!prev.pending) return prev;
    const { page } = prev.pending;
    const boundary = prev.items.findIndex(b => b.id === page.at(-1)?.id);
    const items = boundary < 0 ? page : [...page, ...prev.items.slice(boundary + 1)];
    return { ...prev, items, next: items.length, done: boundary < 0 ? page.length < PAGE : prev.done, pending: undefined };
  });
  const retry = () => {
    if (!failed || request.busy) return;
    request.paused = false;
    void load(failed);
  };
  // Posts that left the query on the server; the next page starts that many earlier.
  const drop = (ids: string[]) =>
    setList((prev) => {
      const items = prev.items.filter((b) => !ids.includes(b.id));
      const gone = prev.items.length - items.length;
      return { ...prev, items, next: prev.next - gone, total: prev.total && prev.total - gone };
    });
  return { ...list, failed, retry, loading: !failed && list.key !== key, more: () => void load("more"), merge, drop };

}

export type TimelineProps = {
  t: ReturnType<typeof useTimeline>;
  edits: Record<string, Bookmark>;
  selected?: string;
  /** The posts in the selection bar's selection. */
  picked: Set<string>;
  marks: Record<string, Tag>;
  /** The library's platforms, collections and tags: what the table's filters offer. */
  facets?: Facets;
  /** Classes of the column the rows sit in; the scroller around it spans the whole panel so the wheel works anywhere. */
  column: string;
  /** Set when rows of several platforms are mixed, so each row shows whose it is. */
  platform?: (id: string) => Plugin;
  onSelect(id: string): void;
  /** Toggles a post in the selection. */
  onPick(id: string): void;
  onClick(id: string, to?: Reach): void;
  onTags(id: string, tags: string[]): void;
  onTag(tag: string): void;
  /** The table sorts; the feed shows the same order. */
  sort: Sort;
  onSort(sort: Sort): void;
  children: ReactNode;
};

/** Renders only the rows near the viewport, placed by their measured heights, so the DOM stays small at any depth. */
function Timeline({ t, edits, selected, picked, marks, column, platform, onSelect, onPick, onClick, onTags, onTag, children }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [heights] = useState(() => new Map<string, number>());
  const [view, setView] = useState({ top: 0, height: 0 });
  const [, remeasured] = useReducer((n: number) => n + 1, 0);
  const [observer] = useState(
    () =>
      new ResizeObserver((entries) => {
        const s = scroller.current;
        if (!s) return;
        const top = s.scrollTop;
        let shift = 0;
        for (const { target } of entries) {
          const el = target as HTMLElement;
          if (el === s) continue;
          const body = el.querySelector(".plugin-body")!;
          body.toggleAttribute("data-clamped", body.scrollHeight > body.clientHeight);
          const before = heights.get(el.dataset.id!) ?? ESTIMATE;
          heights.set(el.dataset.id!, el.offsetHeight);
          // A row above the viewport changing height would push what is being read, so the scroll position absorbs it.
          if (el.offsetTop < top) shift += el.offsetHeight - before;
        }
        if (shift) s.scrollTop = top + shift;
        setView({ top: s.scrollTop, height: s.clientHeight });
        remeasured();
      }),
  );
  useEffect(() => {
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => void (scroller.current!.scrollTop = 0), [t.key]);

  const offsets = [0];
  for (const b of t.items) offsets.push(offsets.at(-1)! + (heights.get(b.id) ?? ESTIMATE));
  const at = (y: number) => {
    const i = offsets.findIndex((o) => o > y);
    return i < 0 ? t.items.length : Math.max(0, i - 1);
  };
  const first = at(view.top - OVERSCAN);
  const last = Math.min(t.items.length, at(view.top + view.height + OVERSCAN) + 1);
  useEffect(() => {
    if (offsets.at(-1)! - view.top - view.height < OVERSCAN) t.more();
  });

  const keys = useRef<(e: KeyboardEvent) => void>(null);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const step = STEPS[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
    const inList = el === document.body || scroller.current!.contains(el);
    if (e.key.startsWith("Arrow") && !inList) return; // arrows scroll the reading pane when focus is there
    const i = t.items.findIndex((b) => b.id === selected);
    e.preventDefault();
    const j = Math.min(Math.max(i + step, 0), t.items.length - 1);
    if (j < 0) return;
    const s = scroller.current!;
    if (offsets[j]! < s.scrollTop) s.scrollTop = offsets[j]!;
    else if (offsets[j + 1]! > s.scrollTop + s.clientHeight) s.scrollTop = Math.min(offsets[j]!, offsets[j + 1]! - s.clientHeight);
    // Those offsets may be estimates until the row is drawn and measured; then the row itself is brought fully into view.
    const id = t.items[j]!.id;
    requestAnimationFrame(() => requestAnimationFrame(() => row(id)?.scrollIntoView({ block: "nearest" })));
    onSelect(id);
    if (inList) row(id)?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current!(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      ref={scroller}
      className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none]"
      onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
    >
      <div className={cn("min-h-full", column)}>
        <div role="feed" aria-busy={t.loading} className="relative" style={{ paddingTop: offsets[first], paddingBottom: offsets.at(-1)! - offsets[last]! }}>
          {t.items.slice(first, last).map((b, i) => (
            <Row
              key={b.id}
              b={edits[b.id] ? { ...b, ...edits[b.id] } : b}
              position={first + i + 1}
              selected={b.id === selected}
              picked={picked.has(b.id)}
              marks={marks}
              platform={platform?.(b.plugin)}
              observer={observer}
              onClick={onClick}
              onPick={onPick}
              onTags={onTags}
              onTag={onTag}
            />
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}

type RowProps = {
  b: RenderedBookmark;
  position: number;
  selected: boolean;
  picked: boolean;
  marks: Record<string, Tag>;
  platform?: Plugin;
  observer: ResizeObserver;
  onClick(id: string, to?: Reach): void;
  onPick(id: string): void;
  onTags(id: string, tags: string[]): void;
  onTag(tag: string): void;
};

// Quiet at rest, as bright as the text on the row's hover or focus, brightest on its own hover.
const ACTION = "rounded-full text-muted-foreground/64 group-hover/row:text-muted-foreground group-focus-within/row:text-muted-foreground hover:text-foreground!";

const Row = memo(function Row({ b, position, selected, picked, marks, platform, observer, onClick, onPick, onTags, onTag }: RowProps) {
  return (
    <article
      ref={(el) => {
        observer.observe(el!);
        return () => observer.unobserve(el!);
      }}
      data-id={b.id}
      tabIndex={0}
      aria-posinset={position}
      aria-setsize={-1}
      aria-current={selected || undefined}
      data-picked={picked || undefined}
      // Hover and selection use the sidebar's neutral surfaces, one step apart, so selection reads the same everywhere.
      className="group/row relative cursor-pointer border-b p-4 ps-10 outline-none [--row-actions:5.25rem] hover:bg-sidebar-accent/50 aria-current:bg-sidebar-accent data-picked:bg-brand/10 focus-visible:not-aria-current:ring-2 focus-visible:not-aria-current:ring-ring focus-visible:not-aria-current:ring-inset"
      onClick={(e) => {
        // A drag that selected text is not a click on the post, nor is a click in the row's tag picker, which React bubbles here from its portal.
        if (!e.currentTarget.contains(e.target as Node) || (e.target as Element).closest(INTERACTIVE) || getSelection()?.toString()) return;
        onClick(b.id);
      }}
    >
      {/* The gutter's box: out of sight until the row is hovered or something is picked, then the one way to pick. */}
      <Checkbox
        aria-label="Select"
        checked={picked}
        onCheckedChange={() => onPick(b.id)}
        className="absolute start-3 top-5 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-checked:opacity-100"
      />
      {/* The actions sit at the card's bottom-right on a 28 px line the card leaves free: its metrics line (which reserves
          --row-actions). A card that ends in anything else gets a line added for them. */}
      <div className={cn("relative", !endsWithMetrics(b.view) && "pb-7")}>
        {/* Clamped here, whatever the plugin renders; a fade marks the cut. */}
        <PluginView
          bookmark={b}
          mode="card"
          className="max-h-200 overflow-clip data-clamped:[mask-image:linear-gradient(#000_calc(100%-3rem),transparent)]"
        />
        <div className="absolute -end-1.5 bottom-0 flex h-7 items-center">
          <TooltipGroup>
            <TagPicker
              value={b.tags}
              tags={Object.values(marks)}
              onChange={(next) => onTags(b.id, next)}
              trigger={
                <IconButton label="Add tag" className={ACTION}>
                  <TagIcon />
                </IconButton>
              }
            />
            <IconButton label={b.note || "Add note"} className={cn(ACTION, b.note && "text-foreground!")} onClick={() => onClick(b.id, "note")}>
              <NotebookPenIcon />
            </IconButton>
            <IconButton label="Open original" className={ACTION} render={<a href={b.url} target="_blank" rel="noreferrer" />}>
              {/* With several platforms in the list, the link wears the platform's icon, so every row shows whose it is in the same spot. */}
              {platform ? <PlatformIcon plugin={platform} post={b} className="size-3.5 opacity-70 group-hover/row:opacity-100" /> : <ArrowUpRightIcon />}
            </IconButton>
          </TooltipGroup>
        </div>
      </div>
      {b.tags.length > 0 && (
        <footer className="mt-3 flex flex-wrap items-center gap-1.5">
          {b.tags.map((t) => (
            <TagPill key={t} name={t} style={marks[t]} onClick={() => onTag(t)} />
          ))}
        </footer>
      )}
    </article>
  );
});

/** Placeholders shaped like the two row kinds: a post (avatar, name, text) and a video (thumbnail, title, channel). */
function SkeletonPost() {
  return (
    <div className="flex gap-3 border-b p-4">
      <Skeleton className="size-9 shrink-0 rounded-full" />
      <div className="grid flex-1 gap-2 pt-1">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </div>
    </div>
  );
}

function SkeletonVideo() {
  return (
    <div className="flex gap-3 border-b p-4">
      <Skeleton className="aspect-video w-42 shrink-0 rounded-xl" />
      <div className="grid flex-1 content-start gap-2 pt-1">
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </div>
  );
}
