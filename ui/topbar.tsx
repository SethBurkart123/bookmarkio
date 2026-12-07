import { FileTextIcon, LayoutGridIcon, LayoutListIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, Table2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Account, Facets, PageSummary, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { typing } from "./keys.ts";
import type { Plugin } from "./feed.tsx";
import { TileSize } from "./grid.tsx";
import { collectionIcon, combine, ownCollections, PlatformIcon, type Single } from "./filters.tsx";
import { openPage, pageTitle } from "./notes/pages.ts";
import { PILL, TagMark } from "./tags.tsx";
import { useNav } from "./url.ts";
import {
  Autocomplete,
  AutocompleteCollection,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  AutocompletePrimitive,
} from "@/components/ui/autocomplete";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { SidebarTrigger, useSidebar } from "@/components/fluid/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipGroup } from "@/components/fluid/tooltip";
import { cn } from "@/lib/utils";

export type View = "feed" | "table" | "grid";
type Entry = { key: string; icon: ReactNode; label: string; note?: string; end?: ReactNode; run(): void };
type Group = { value: "Filters" | "Pages" | "Posts" | "Commands"; items: Entry[] };
type Results = { query: string; count: number; loading: boolean };
type Props = {
  facets?: Facets;
  accounts: Account[];
  plugins: Plugin[];
  filters: Single[];
  onFilters(filters: Single[]): void;
  onAdd(): void;
  onSettings(): void;
  view: View;
  onView(view: View): void;
};

const number = new Intl.NumberFormat();
const VIEWS = [
  { value: "feed", label: "Feed", Icon: LayoutListIcon },
  { value: "table", label: "Table", Icon: Table2Icon },
  { value: "grid", label: "Grid", Icon: LayoutGridIcon },
] as const;
const search = (query: string) => dispatchEvent(new CustomEvent("bookmarkest:search", { detail: query }));

/** The app's one search, always at the top: filters, posts and commands as you type; Enter searches the current view. */
export function TopBar({ facets, accounts, plugins, filters: picked, onFilters, onAdd, onSettings, view, onView }: Props) {
  const { q } = useNav();
  const [text, setText] = useState(q);
  const [open, setOpen] = useState(false);
  const [posts, setPosts] = useState<RenderedBookmark[]>([]);
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [results, setResults] = useState<Results>();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null); // the field and the picked filters under it; the list opens below both
  const { isMobile } = useSidebar();
  const highlighted = useRef<Entry>(undefined);
  const from = useRef<{ sent?: Single[]; base: Single[] }>({ base: [] }); // the selection as the sidebar or a feed tag left it; the search adds to it
  const query = text.trim();
  const needle = query.toLowerCase();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return; // the field sits behind an open dialog's backdrop
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e);
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (plain && e.key === "/")) input.current?.select();
      else if (plain && e.key === "a") onAdd();
      else return;
      e.preventDefault();
    };
    const onResults = (e: Event) => setResults((e as CustomEvent<Results>).detail);
    addEventListener("keydown", onKey);
    addEventListener("bookmarkest:results", onResults);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("bookmarkest:results", onResults);
    };
  }, []);

  // Back and Forward bring their search back into the field.
  useEffect(() => setText(q), [q]);
  // An empty field is no search, however it got empty.
  useEffect(() => void (query || search("")), [query]);

  useEffect(() => {
    if (!query) return setPosts([]);
    let live = true; // keeps the last results on screen until the newest query answers
    const timer = setTimeout(() => {
      api("GET /api/bookmarks", { query: { q: query, limit: 5, ...combine(picked) } }).then((found) => live && setPosts(found));
      api("GET /api/pages", { query: { q: query } }).then((found) => live && setPages(found.slice(0, 5)));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, picked]);

  const platform = (id: string) => plugins.find((p) => p.id === id) ?? { id, name: id };
  // A platform or collection as the sidebar shows it; a collection's platform follows it, quieter.
  const scope = (f: Single, size = "size-4") => {
    const p = platform(f.plugin!);
    if (!f.collection) return { icon: <PlatformIcon plugin={p} className={size} />, label: f.author ?? p.name };
    const Icon = collectionIcon(f.collection);
    return { icon: <Icon className={cn(size, "shrink-0 text-muted-foreground")} />, label: f.collection, note: p.name };
  };
  // Picking adds to the selection; what is already picked is not offered again.
  const isPicked = (f: Single) => picked.some((x) => x.plugin === f.plugin && x.collection === f.collection && x.tag === f.tag);
  const base = picked === from.current.sent ? from.current.base : picked;
  const change = (next: Single[]) => {
    from.current = { sent: next, base };
    onFilters(next);
  };
  const pick = (f: Single) => change([...picked, f]);
  // Facet counts are over everything, so once a pick would combine with others they would mislead.
  const count = (n: number) => <span className="text-muted-foreground text-xs tabular-nums">{number.format(n)}</span>;
  const facet = (n: number) => (picked.length ? undefined : count(n));
  const match = (...names: string[]) => names.join(" ").toLowerCase().includes(needle);
  const ready = accounts.filter((a) => a.enabled && a.status === "idle");

  // With nothing typed, the most used tags, so a second and third tag are one keystroke away.
  const filters: Entry[] = [
    ...(facets?.tags ?? [])
      .filter((t) => match(t.name) && !isPicked({ tag: t.name }))
      .map((t) => ({ key: `#${t.name}`, icon: <span className="grid size-4 shrink-0 place-items-center"><TagMark {...t} /></span>, label: t.name, end: facet(t.count), run: () => pick({ tag: t.name }) })),
    ...(facets?.plugins ?? [])
      .flatMap((p): { f: Single; n: number; names: string[] }[] => [
        { f: { plugin: p.id }, n: p.count, names: [p.name] },
        ...ownCollections(p).map((c) => ({ f: { plugin: p.id, collection: c.name }, n: c.count, names: [p.name, c.name] })),
      ])
      .filter(({ f, names }) => needle && match(...names) && !isPicked(f))
      .map(({ f, n }) => ({
        key: `${f.plugin}/${f.collection ?? ""}`,
        ...scope(f),
        end: facet(n),
        run: () => pick(f),
      })),
  ].slice(0, 6);
  const found: Entry[] = !needle
    ? []
    : posts.map((b) => ({
        key: b.id,
        icon: <PlatformIcon plugin={platform(b.plugin)} />,
        label: b.title || b.author || platform(b.plugin).name,
        note: b.title ? b.author : b.text.split("\n", 1)[0],
        run: () => dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: b.id })),
      }));
  const notes: Entry[] = !needle
    ? []
    : pages.map((p) => ({
        key: `page:${p.id}`,
        icon: p.icon ? <span className="grid size-4 shrink-0 place-items-center text-sm leading-none">{p.icon}</span> : <FileTextIcon />,
        label: pageTitle(p),
        run: () => openPage(p.id),
      }));
  const commands: Entry[] = [
    { key: "add", icon: <PlusIcon />, label: "Add a link", end: <Kbd>A</Kbd>, run: onAdd },
    { key: "settings", icon: <SettingsIcon />, label: "Settings", run: onSettings },
    ...(ready.length ? [{ key: "sync", icon: <RefreshCwIcon />, label: "Sync all", run: () => ready.forEach((a) => api("POST /api/accounts/:id/sync", { id: a.id })) }] : []),
  ].filter((c) => match(c.label));
  // Each kind of result is one group, in this order; a new kind is one more entry here and in Group.
  const groups = ([
    { value: "Filters", items: filters },
    { value: "Pages", items: notes },
    { value: "Posts", items: found },
    { value: "Commands", items: commands },
  ] satisfies Group[]).filter((g) => g.items.length);
  const shown = open && groups.length > 0;

  // A lone filter from the sidebar shows there; chips show what the search added or combined, and a creator, which the sidebar has no row for.
  // So Backspace, which takes the last chip, stops once only the sidebar's own selection is left.
  const chipped = picked.length > 1 || picked.some((f) => !base.includes(f)) || picked[0]?.author;
  const chips = (chipped ? picked : []).map((f) => ({
    key: JSON.stringify(f),
    ...(f.tag ? { icon: <TagMark {...facets?.tags.find((t) => t.name === f.tag)} />, label: f.tag, note: undefined } : scope(f, "size-3.5")),
    remove: () => change(picked.filter((x) => x !== f)),
  }));

  const choose = (entry: Entry, group: Group["value"]) => {
    // A filter narrows what you type next, so the field and its list stay; anything else moves on.
    if (group === "Filters") setText("");
    else {
      setOpen(false);
      input.current?.blur();
    }
    entry.run();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler?(): void }) => {
    if (e.key === "Enter" && !highlighted.current) {
      setOpen(false);
      search(query);
      input.current?.blur();
    } else if (e.key === "Escape") {
      e.preventBaseUIHandler?.();
      e.stopPropagation(); // the timeline would blur the field at once
      if (text) setText("");
      else if (shown) setOpen(false);
      else input.current?.blur();
    } else if (e.key === "Backspace" && !text && !e.repeat && chips.length) {
      chips.at(-1)!.remove();
    } else return;
    e.preventDefault();
  };

  return (
    <header data-drag-region className="grid shrink-0 grid-cols-[1fr_minmax(0,32rem)_1fr] items-start gap-x-3 border-b px-3 py-2">
      <div className="flex h-8 items-center">
        {/* The sidebar is always there on desktop; only a narrow window folds it into a sheet. */}
        {isMobile && <SidebarTrigger size="icon-compact" />}
      </div>
      <div ref={box} className="min-w-0">
        <Autocomplete
          items={groups}
          mode="none"
          openOnInputClick // also keeps the list open when the text is cleared
          open={shown}
          onOpenChange={(next, { reason }) => reason === "item-press" || setOpen(next)} // choose() decides whether a pick closes it
          value={text}
          onValueChange={(next, { reason }) => reason === "item-press" || setText(next)}
          itemToStringValue={(e) => (e as Entry).label}
          onItemHighlighted={(e) => (highlighted.current = e as Entry | undefined)}
        >
          <label
            className="group/field flex h-8 min-w-0 cursor-text items-center gap-2 rounded-lg border border-transparent bg-muted ps-2.5 pe-1.5 text-sm transition-colors focus-within:border-input focus-within:bg-background"
          >
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <AutocompletePrimitive.Input
              ref={input}
              placeholder="Search"
              aria-label="Search"
              className="h-full min-w-16 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
              onFocus={() => setOpen(true)}
              onKeyDown={onKeyDown}
            />
            {results?.query ? (
              results.loading ? <Spinner className="size-4 text-muted-foreground" /> : count(results.count)
            ) : (
              <Kbd className="group-focus-within/field:hidden">/</Kbd>
            )}
          </label>
          <AutocompletePopup anchor={box} sideOffset={6} className="w-(--anchor-width) rounded-xl *:min-w-0">
            <AutocompleteList>
              {(group: Group) => (
                <AutocompleteGroup key={group.value} items={group.items}>
                  {groups.length > 1 && <AutocompleteGroupLabel>{group.value}</AutocompleteGroupLabel>}
                  <AutocompleteCollection>
                    {(e: Entry) => (
                      <AutocompleteItem
                        key={e.key}
                        value={e}
                        className="gap-2.5 rounded-md px-2 sm:min-h-8 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
                        onClick={() => choose(e, group.value)}
                      >
                        {e.icon}
                        <span className="min-w-0 flex-1 truncate">{e.label}</span>
                        {e.note && <span className="max-w-2/5 shrink-0 truncate text-muted-foreground text-xs">{e.note}</span>}
                        {e.end}
                      </AutocompleteItem>
                    )}
                  </AutocompleteCollection>
                </AutocompleteGroup>
              )}
            </AutocompleteList>
          </AutocompletePopup>
        </Autocomplete>
        {/* What the search is narrowed to, under the field; one click (or Backspace in the empty field) takes one away. */}
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-2">
            {chips.map((c) => (
              <button key={c.key} type="button" aria-label={`Remove ${c.label}`} className={cn(PILL, "group/chip h-7 gap-1.5 ps-2.5 pe-1 text-[13px]")} onClick={c.remove}>
                {c.icon}
                <span className="truncate">
                  {c.label} {c.note && <span className="text-muted-foreground">{c.note}</span>}
                </span>
                <span className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground group-hover/chip:bg-accent group-hover/chip:text-foreground">
                  <XIcon className="size-3.5" />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center gap-3 justify-self-end">
        {view === "grid" && <TileSize />}
        <SegmentedControl size="sm" role="group" aria-label="View">
          <TooltipGroup>
            {VIEWS.map(({ value, label, Icon }) => (
              <Tooltip key={value} content={label} side="bottom">
                <SegmentedControlItem aria-label={label} aria-pressed={view === value} data-pressed={view === value ? "" : undefined} onClick={() => onView(value)}>
                  <Icon />
                </SegmentedControlItem>
              </Tooltip>
            ))}
          </TooltipGroup>
        </SegmentedControl>
      </div>
    </header>
  );
}

function Kbd({ className, children }: { className?: string; children: ReactNode }) {
  return <kbd className={cn("grid h-5 min-w-5 place-items-center rounded border px-1 font-sans text-muted-foreground text-xs", className)}>{children}</kbd>;
}
