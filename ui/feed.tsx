import { ChevronRightIcon, SearchIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { Account, Api, Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Detail } from "./detail.tsx";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

const PAGE = 50;
const MATCHES = 200; // the server ranks at most this many search results, so they load in one request
const ESTIMATE = 240; // px, a row's height until it has been measured
const OVERSCAN = 1200; // px rendered, and loaded, beyond the viewport
// Clicks on these inside a row do their own thing instead of opening the post.
const INTERACTIVE = "a, button, details, video, audio, input, textarea, select, label";
const STEPS: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
const number = new Intl.NumberFormat();

/** One plugin or collection, plus one tag. */
export type Filter = { plugin?: string; collection?: string; tag?: string };
type Query = Omit<Api["GET /api/bookmarks"]["query"], "offset" | "limit">;
type Props = {
  plugins: { id: string; name: string }[];
  accounts: Account[];
  filter: Filter;
  onFilter(filter: Filter): void;
  tags: Facets["tags"];
  refresh: number;
  onConnect(): void;
};

const typing = (el: Element) => el.closest("input, textarea, select, [contenteditable]");
const row = (id?: string) => (id ? document.querySelector<HTMLElement>(`article[data-id="${CSS.escape(id)}"]`) : null);

export function Feed({ plugins, accounts, filter, onFilter, tags, refresh, onConnect }: Props) {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<string>();
  const [sheet, setSheet] = useState(false);
  const [edits, setEdits] = useState<Record<string, Bookmark>>({});
  const wide = useMediaQuery("(min-width: 1200px)");
  const search = useRef<HTMLInputElement>(null);
  const pane = useRef<HTMLElement>(null);
  // Removing an account removes its posts, so the list starts over.
  const t = useTimeline({ q, ...filter }, accounts.map((a) => a.id).join(), refresh);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 200);
    return () => clearTimeout(timer);
  }, [input]);

  const click = (id: string) => {
    setSelected(id);
    if (!wide) setSheet(true);
  };
  const close = () => (wide ? setSelected(undefined) : setSheet(false));

  // The ⌘K palette opens posts and runs searches here, since this view owns that state.
  useEffect(() => {
    const open = (e: Event) => click((e as CustomEvent<string>).detail);
    const find = (e: Event) => setInput((e as CustomEvent<string>).detail);
    addEventListener("bookmarkest:open-post", open);
    addEventListener("bookmarkest:search", find);
    return () => {
      removeEventListener("bookmarkest:open-post", open);
      removeEventListener("bookmarkest:search", find);
    };
  }, [wide]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || (sheet && !wide)) return; // the sheet handles its own Escape
      if (typing(el)) return e.key === "Escape" && el.blur();
      if (e.key === "/") search.current?.focus();
      else if (e.key === "Escape") {
        if (pane.current?.contains(el)) row(selected)?.focus() ?? el.blur();
        else if (input) setInput("");
        else setSelected(undefined);
      } else if (e.key === "Enter") {
        const id = el === document.body ? selected : el.closest<HTMLElement>("article[data-id]")?.dataset.id;
        if (!id) return;
        setSelected(id);
        if (wide) pane.current?.focus();
        else setSheet(true);
      } else if (e.key === "t" || e.key === "n") document.getElementById(e.key === "t" ? "tags" : "note")?.focus();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [selected, input, sheet, wide]);

  if (accounts.length === 0)
    return (
      <Centered>
        Connect a platform to bring your saved posts here.
        <Button className="mt-4" onClick={onConnect}>
          Open Integrations
        </Button>
      </Centered>
    );

  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  const where = filter.collection ?? (filter.plugin && (names[filter.plugin] ?? filter.plugin));
  const syncing = accounts.find((a) => a.status === "syncing");
  const detail = selected && (
    <Detail
      id={selected}
      refresh={refresh}
      tags={tags}
      sheet={!wide}
      onClose={close}
      onSaved={(b) => setEdits((all) => ({ ...all, [b.id]: b }))}
    />
  );

  let end: ReactNode;
  if (!t.done)
    end = (
      // Only appears if loading takes longer than 200ms.
      <div className="opacity-100 transition-opacity delay-200 duration-0 starting:opacity-0" aria-hidden>
        <SkeletonRow />
        <SkeletonRow />
      </div>
    );
  else if (t.items.length > 0) end = null;
  else if (q)
    end = (
      <Centered>
        No posts match “{q}”{where && ` in ${where}`}.
        {(filter.plugin || filter.tag) && (
          <Button variant="outline" className="mt-4" onClick={() => onFilter({})}>
            Search all posts
          </Button>
        )}
      </Centered>
    );
  else if (filter.tag) end = <Centered>Nothing tagged {filter.tag} yet.</Centered>;
  else if (syncing)
    end = (
      <Centered>
        <Spinner aria-label={`Syncing ${names[syncing.plugin] ?? syncing.plugin}`} />
      </Centered>
    );
  else end = <Centered>Nothing saved here yet.</Centered>;

  return (
    <div className="flex h-full min-h-0">
      <section className="flex w-full min-w-0 shrink-0 flex-col md:max-w-160 md:border-e min-[1200px]:w-[clamp(440px,42vw,600px)]">
        <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
          <SidebarTrigger className="-ms-1.5 min-[800px]:hidden" />
          <InputGroup>
            <InputGroupAddon>{t.loading && q ? <Spinner /> : <SearchIcon />}</InputGroupAddon>
            {filter.tag && (
              <InputGroupAddon className="pe-0">
                <button
                  type="button"
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-accent ps-2 pe-1 text-foreground text-xs"
                  aria-label={`Remove tag filter ${filter.tag}`}
                  onClick={() => onFilter({ ...filter, tag: undefined })}
                >
                  {filter.tag}
                  <XIcon className="size-3.5" />
                </button>
              </InputGroupAddon>
            )}
            <InputGroupInput
              ref={search}
              type="search"
              placeholder={where ? `Search ${where}` : "Search"}
              aria-label="Search posts"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            {q && !t.loading && (
              <InputGroupAddon align="inline-end" className="text-xs tabular-nums">
                {number.format(t.items.length)}
              </InputGroupAddon>
            )}
          </InputGroup>
        </header>
        <Timeline t={t} edits={edits} selected={selected} onSelect={setSelected} onClick={click} onTag={(tag) => onFilter({ ...filter, tag })}>
          {end}
        </Timeline>
      </section>
      {wide ? (
        <aside ref={pane} tabIndex={-1} aria-label="Post" className="min-w-0 flex-1 overflow-y-auto overscroll-contain bg-background outline-none [scrollbar-gutter:stable]">
          {detail}
        </aside>
      ) : (
        <Sheet
          open={sheet && !!selected}
          onOpenChange={(open) => {
            if (open) return;
            setSheet(false);
            row(selected)?.focus();
          }}
        >
          <SheetPopup showCloseButton={false} className="max-w-140 max-md:w-full max-md:max-w-none">
            <SheetTitle className="sr-only">Post</SheetTitle>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-popover">{detail}</div>
          </SheetPopup>
        </Sheet>
      )}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center p-6 text-center text-muted-foreground text-sm">{children}</div>;
}

type List = { key?: string; items: RenderedBookmark[]; next: number; done: boolean; fresh: RenderedBookmark[]; gap: boolean };

/**
 * Pages of a query, plus posts that arrived since: each refresh fetches only the first page and keeps the posts
 * above the newest one shown in `fresh`, so nothing under the reader moves until `merge` puts them on top.
 */
function useTimeline(query: Query, scope: string, refresh: number) {
  const key = JSON.stringify([query, scope]);
  const [list, setList] = useState<List>({ items: [], next: 0, done: false, fresh: [], gap: false });
  const latest = useRef(key);
  const busy = useRef(false);
  latest.current = key;
  const get = (offset: number, limit: number) => api("GET /api/bookmarks", { query: { ...query, offset, limit } });

  // Keeps the old list on screen until the new one arrives.
  const reset = () => {
    const limit = query.q ? MATCHES : PAGE;
    void get(0, limit).then((items) => key === latest.current && setList({ key, items, next: items.length, done: items.length < limit, fresh: [], gap: false }));
  };
  useEffect(reset, [key]);

  useEffect(() => {
    if (!list.key) return;
    void get(0, PAGE).then((page) =>
      setList((prev) => {
        if (prev.key !== key) return prev;
        const shown = new Set(prev.items.map((b) => b.id));
        const i = page.findIndex((b) => shown.has(b.id));
        // No overlap with the first page means more arrived than fit in it, so merging starts over.
        return { ...prev, fresh: i < 0 ? page : page.slice(0, i), gap: i < 0 };
      }),
    );
  }, [refresh]);

  const more = () => {
    if (busy.current || list.done || list.key !== key) return;
    busy.current = true;
    void get(list.next, PAGE)
      .then((page) =>
        setList((prev) => {
          if (prev.key !== key) return prev;
          // Arrivals shift every offset down, so a page can repeat rows already shown.
          const shown = new Set(prev.items.map((b) => b.id));
          return { ...prev, items: [...prev.items, ...page.filter((b) => !shown.has(b.id))], next: prev.next + page.length, done: page.length < PAGE };
        }),
      )
      .finally(() => (busy.current = false));
  };

  const merge = () =>
    list.gap ? reset() : setList((prev) => ({ ...prev, items: [...prev.fresh, ...prev.items], next: prev.next + prev.fresh.length, fresh: [] }));

  return { ...list, loading: list.key !== key, more, merge };
}

type TimelineProps = {
  t: ReturnType<typeof useTimeline>;
  edits: Record<string, Bookmark>;
  selected?: string;
  onSelect(id: string): void;
  onClick(id: string): void;
  onTag(tag: string): void;
  children: ReactNode;
};

/** Renders only the rows near the viewport, placed by their measured heights, so the DOM stays small at any depth. */
function Timeline({ t, edits, selected, onSelect, onClick, onTag, children }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [heights] = useState(() => new Map<string, number>());
  const [view, setView] = useState({ top: 0, height: 0 });
  const [, remeasured] = useReducer((n: number) => n + 1, 0);
  const [observer] = useState(
    () =>
      new ResizeObserver((entries) => {
        const s = scroller.current!;
        const top = s.scrollTop;
        let shift = 0;
        for (const { target } of entries) {
          const el = target as HTMLElement;
          if (el === s) continue;
          const body = el.firstElementChild!;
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
  const atTop = view.top < 1;

  useEffect(() => {
    if (offsets.at(-1)! - view.top - view.height < OVERSCAN) t.more();
  });
  useEffect(() => {
    if (atTop && t.fresh.length) t.merge();
  }, [atTop, t.fresh]);

  const keys = useRef<(e: KeyboardEvent) => void>(null);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const step = STEPS[e.key];
    if ((!step && e.key !== "o") || e.metaKey || e.ctrlKey || e.altKey || typing(el)) return;
    const inList = el === document.body || scroller.current!.contains(el);
    if (e.key.startsWith("Arrow") && !inList) return; // arrows scroll the reading pane when focus is there
    const i = t.items.findIndex((b) => b.id === selected);
    e.preventDefault();
    if (!step) return void (i >= 0 && Object.assign(document.createElement("a"), { href: t.items[i]!.url, target: "_blank", rel: "noreferrer" }).click());
    const j = Math.min(Math.max(i + step, 0), t.items.length - 1);
    if (j < 0) return;
    const s = scroller.current!;
    if (offsets[j]! < s.scrollTop) s.scrollTop = offsets[j]!;
    else if (offsets[j + 1]! > s.scrollTop + s.clientHeight) s.scrollTop = Math.min(offsets[j]!, offsets[j + 1]! - s.clientHeight);
    onSelect(t.items[j]!.id);
    if (inList) row(t.items[j]!.id)?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current!(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="relative min-h-0 flex-1">
      {t.fresh.length > 0 && !atTop && (
        <button
          type="button"
          className="absolute start-1/2 top-2 z-10 -translate-x-1/2 rounded-full border bg-popover px-3 py-1 text-xs tabular-nums shadow-md"
          onClick={() => (scroller.current!.scrollTop = 0)}
        >
          ↑ {t.gap ? `${PAGE}+` : t.fresh.length} new
        </button>
      )}
      <div
        ref={scroller}
        className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
        onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
      >
        <div role="feed" aria-busy={t.loading} className="relative" style={{ paddingTop: offsets[first], paddingBottom: offsets.at(-1)! - offsets[last]! }}>
          {t.items.slice(first, last).map((b, i) => (
            <Row
              key={b.id}
              b={edits[b.id] ? { ...b, ...edits[b.id] } : b}
              position={first + i + 1}
              selected={b.id === selected}
              observer={observer}
              onClick={onClick}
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
  observer: ResizeObserver;
  onClick(id: string): void;
  onTag(tag: string): void;
};

const Row = memo(function Row({ b, position, selected, observer, onClick, onTag }: RowProps) {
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
      className="border-b px-4 py-3 outline-none hover:bg-accent aria-current:bg-brand/8"
      onClick={(e) => {
        // A drag that selected text is not a click on the post.
        if ((e.target as Element).closest(INTERACTIVE) || getSelection()?.toString()) return;
        onClick(b.id);
      }}
    >
      {/* Clamped here, whatever the plugin renders; a fade marks the cut. */}
      <div
        data-view="card"
        className="plugin-body max-h-160 overflow-clip data-clamped:[mask-image:linear-gradient(#000_calc(100%-4rem),transparent)]"
        dangerouslySetInnerHTML={{ __html: b.html }}
      />
      {(b.tags.length > 0 || b.note) && (
        <footer className="mt-2 flex flex-wrap items-center gap-x-3 text-muted-foreground text-xs">
          {b.tags.map((t) => (
            <button key={t} type="button" className="-my-1 py-1 hover:text-foreground" onClick={() => onTag(t)}>
              {t}
            </button>
          ))}
          {b.note && (
            <span className="text-sm" role="img" aria-label="Has a note" title={b.note}>
              ✎
            </span>
          )}
        </footer>
      )}
    </article>
  );
});

function SkeletonRow() {
  return (
    <div className="flex gap-3 border-b px-4 py-3">
      <Skeleton className="size-9 shrink-0 rounded-full" />
      <div className="grid flex-1 gap-2">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3 w-1/4" />
        <Skeleton className="h-16" />
      </div>
    </div>
  );
}

const CLOSED = "bookmarkest.closed-platforms";

type FiltersProps = { facets: Facets; filter: Filter; onFilter(filter: Filter): void; accounts?: Account[] };

export function Filters({ facets, filter, onFilter, accounts = [] }: FiltersProps) {
  const { setOpenMobile } = useSidebar();
  const [closed, setClosed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED) ?? "[]");
    } catch {
      return [];
    }
  });
  const [allTags, setAllTags] = useState(false);
  const pick = (next: Filter) => {
    onFilter(next);
    setOpenMobile(false);
  };
  const toggle = (id: string) => {
    const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id];
    setClosed(next);
    try {
      localStorage.setItem(CLOSED, JSON.stringify(next));
    } catch {}
  };
  const { tag } = filter;
  const total = facets.plugins.reduce((sum, p) => sum + p.count, 0);
  // Keep a selected tag listed after its last post loses it, so it can still be unselected.
  const tags = tag && !facets.tags.some((t) => t.name === tag) ? [...facets.tags, { name: tag, count: 0 }] : facets.tags;
  return (
    <>
      <SidebarGroup>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={!filter.plugin} aria-pressed={!filter.plugin} onClick={() => pick({ tag })}>
              <Choice name="All posts" count={total} />
            </SidebarMenuButton>
          </SidebarMenuItem>
          {facets.plugins.map((p) => {
            const pressed = filter.plugin === p.id && !filter.collection;
            const open = !closed.includes(p.id);
            const mine = accounts.filter((a) => a.plugin === p.id);
            const syncing = mine.some((a) => a.status === "syncing");
            const stuck = mine.some((a) => a.status === "paused" || a.status === "needs_auth");
            return (
              <SidebarMenuItem key={p.id}>
                <SidebarMenuButton className="ps-7" isActive={pressed} aria-pressed={pressed} onClick={() => pick({ plugin: p.id, tag })}>
                  <Choice name={p.name} count={p.count} />
                  {stuck && <TriangleAlertIcon className="size-3.5 text-warning-foreground" aria-label="Needs attention" />}
                </SidebarMenuButton>
                {syncing && p.collections.length === 0 && <Spinner className="absolute top-2 left-2.5 size-3.5 text-muted-foreground" aria-label="Syncing" />}
                {p.collections.length > 0 && (
                  <SidebarMenuAction
                    className="right-auto left-1 text-muted-foreground"
                    aria-label={p.name}
                    aria-expanded={open}
                    onClick={() => toggle(p.id)}
                  >
                    {syncing ? <Spinner className="size-3.5" aria-label="Syncing" /> : <ChevronRightIcon className={cn(open && "rotate-90")} />}
                  </SidebarMenuAction>
                )}
                {open && p.collections.length > 0 && (
                  <SidebarMenuSub className="me-0 pe-0">
                    {p.collections.map((c) => {
                      const pressed = filter.plugin === p.id && filter.collection === c.name;
                      return (
                        <SidebarMenuSubItem key={c.name}>
                          <SidebarMenuSubButton
                            render={<button type="button" />}
                            className="w-full text-start"
                            isActive={pressed}
                            aria-pressed={pressed}
                            onClick={() => pick({ plugin: p.id, collection: c.name, tag })}
                          >
                            <Choice name={c.name} count={c.count} />
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                )}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroup>
      {tags.length > 0 && (
        <SidebarGroup>
          <SidebarMenu>
            {tags
              .filter((t, i) => allTags || i < 8 || t.name === tag)
              .map((t) => (
                <SidebarMenuItem key={t.name}>
                  <SidebarMenuButton
                    isActive={tag === t.name}
                    aria-pressed={tag === t.name}
                    onClick={() => pick({ ...filter, tag: tag === t.name ? undefined : t.name })}
                  >
                    <Choice name={`# ${t.name}`} count={t.count} />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            {tags.length > 8 && (
              <SidebarMenuItem>
                <SidebarMenuButton className="text-muted-foreground" onClick={() => setAllTags(!allTags)}>
                  {allTags ? "Show fewer" : `Show all ${number.format(tags.length)}`}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
      )}
    </>
  );
}

function Choice({ name, count }: { name: string; count: number }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{number.format(count)}</span>
    </>
  );
}
