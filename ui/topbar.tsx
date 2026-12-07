import { LayoutListIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, Table2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Account, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import type { Filter, Plugin } from "./feed.tsx";
import { collectionIcon, ownCollections, PlatformIcon } from "./filters.tsx";
import { PILL, TagMark } from "./tags.tsx";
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
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type View = "feed" | "table";
type Entry = { key: string; icon: ReactNode; label: string; note?: string; end?: ReactNode; run(): void };
type Group = { value: "Filters" | "Posts" | "Commands"; items: Entry[] };
type Results = { query: string; count: number; loading: boolean };
type Props = {
  facets?: Facets;
  accounts: Account[];
  plugins: Plugin[];
  filter: Filter;
  onFilter(filter: Filter): void;
  onAdd(): void;
  onSettings(): void;
  view: View;
  onView(view: View): void;
};

const number = new Intl.NumberFormat();
const VIEWS = [
  { value: "feed", label: "Feed", Icon: LayoutListIcon },
  { value: "table", label: "Table", Icon: Table2Icon },
] as const;
const typing = (el: Element | null) => el?.closest("input, textarea, select, [contenteditable]");
const search = (query: string) => dispatchEvent(new CustomEvent("bookmarkest:search", { detail: query }));

/** The app's one search, always at the top: filters, posts and commands as you type; Enter searches the current view. */
export function TopBar({ facets, accounts, plugins, filter, onFilter, onAdd, onSettings, view, onView }: Props) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [posts, setPosts] = useState<RenderedBookmark[]>([]);
  const [results, setResults] = useState<Results>();
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLLabelElement>(null);
  const highlighted = useRef<Entry>(undefined);
  const query = text.trim();
  const needle = query.toLowerCase();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el?.closest("[role=dialog], [role=alertdialog]")) return; // a dialog owns the keyboard while open
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !typing(el);
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (plain && e.key === "/")) input.current?.select();
      else if (plain && e.key === "c") onAdd();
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

  // An empty field is no search, however it got empty.
  useEffect(() => void (query || search("")), [query]);

  useEffect(() => {
    if (!query) return setPosts([]);
    let live = true; // keeps the last results on screen until the newest query answers
    const timer = setTimeout(() => api("GET /api/bookmarks", { query: { q: query, limit: 5, ...filter } }).then((found) => live && setPosts(found)), 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, filter.plugin, filter.collection, filter.tag]);

  const platform = (id: string) => plugins.find((p) => p.id === id) ?? { id, name: id };
  // A platform or collection as the sidebar shows it; a collection's platform follows it, quieter.
  const scope = (f: Filter) => {
    const p = platform(f.plugin!);
    if (!f.collection) return { icon: <PlatformIcon plugin={p} />, label: p.name };
    const Icon = collectionIcon(f.collection);
    return { icon: <Icon className="size-4 shrink-0 text-muted-foreground" />, label: f.collection, note: p.name };
  };
  const count = (n: number) => <span className="text-muted-foreground text-xs tabular-nums">{number.format(n)}</span>;
  const match = (...names: string[]) => names.join(" ").toLowerCase().includes(needle);
  const ready = accounts.filter((a) => a.enabled && a.status === "idle");

  const filters: Entry[] = !needle
    ? []
    : [
        ...(facets?.tags ?? [])
          .filter((t) => match(t.name))
          .map((t) => ({ key: `#${t.name}`, icon: <TagMark {...t} />, label: t.name, end: count(t.count), run: () => onFilter({ ...filter, tag: t.name }) })),
        ...(facets?.plugins ?? [])
          .flatMap((p): { f: Filter; n: number; names: string[] }[] => [
            { f: { plugin: p.id }, n: p.count, names: [p.name] },
            ...ownCollections(p).map((c) => ({ f: { plugin: p.id, collection: c.name }, n: c.count, names: [p.name, c.name] })),
          ])
          .filter(({ names }) => match(...names))
          .map(({ f, n }) => ({
            key: `${f.plugin}/${f.collection ?? ""}`,
            ...scope(f),
            end: count(n),
            run: () => onFilter({ ...f, tag: filter.tag }),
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
  const commands: Entry[] = [
    { key: "add", icon: <PlusIcon />, label: "Add a link", end: <Kbd>C</Kbd>, run: onAdd },
    { key: "settings", icon: <SettingsIcon />, label: "Settings", run: onSettings },
    ...(ready.length ? [{ key: "sync", icon: <RefreshCwIcon />, label: "Sync all", run: () => ready.forEach((a) => api("POST /api/accounts/:id/sync", { id: a.id })) }] : []),
  ].filter((c) => match(c.label));
  // Each kind of result is one group, in this order; a new kind (pages) is one more entry here and in Group.
  const groups = ([
    { value: "Filters", items: filters },
    { value: "Posts", items: found },
    { value: "Commands", items: commands },
  ] satisfies Group[]).filter((g) => g.items.length);
  const shown = open && groups.length > 0;

  const tag = filter.tag && { name: filter.tag, ...facets?.tags.find((t) => t.name === filter.tag) };
  const chips = [
    ...(filter.plugin ? [{ ...scope(filter), remove: () => onFilter({ tag: filter.tag }) }] : []),
    ...(tag ? [{ icon: <TagMark {...tag} />, label: tag.name, note: undefined, remove: () => onFilter({ ...filter, tag: undefined }) }] : []),
  ];

  const choose = (entry: Entry, group: Group["value"]) => {
    setOpen(false);
    // A filter narrows what you type next, so the field stays; anything else moves on.
    if (group === "Filters") setText("");
    else input.current?.blur();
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
      if (shown) setOpen(false);
      else if (text) setText("");
      else input.current?.blur();
    } else if (e.key === "Backspace" && !text && chips.length) {
      chips.at(-1)!.remove();
    } else return;
    e.preventDefault();
  };

  return (
    <header data-drag-region className="grid shrink-0 grid-cols-[1fr_minmax(0,32rem)_1fr] items-start gap-x-3 border-b px-3 py-2">
      <div className="flex h-8 items-center">
        <SidebarTrigger className="min-[800px]:invisible" />
      </div>
      <div className="min-w-0">
        <Autocomplete
          items={groups}
          mode="none"
          open={shown}
          onOpenChange={setOpen}
          value={text}
          onValueChange={(next, { reason }) => reason === "item-press" || setText(next)}
          itemToStringValue={(e) => (e as Entry).label}
          onItemHighlighted={(e) => (highlighted.current = e as Entry | undefined)}
        >
          <label
            ref={field}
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
          <AutocompletePopup anchor={field} sideOffset={6} className="w-(--anchor-width) rounded-xl *:min-w-0">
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
                        <span className="min-w-0 flex-1 truncate">
                          {e.label} {e.note && <span className="text-muted-foreground">{e.note}</span>}
                        </span>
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
              <button key={c.label} type="button" aria-label={`Remove ${c.label}`} className={cn(PILL, "group/chip hover:bg-accent")} onClick={c.remove}>
                {c.icon}
                <span className="truncate">
                  {c.label} {c.note && <span className="text-muted-foreground">{c.note}</span>}
                </span>
                <XIcon className="size-3 shrink-0 text-muted-foreground group-hover/chip:text-foreground" />
              </button>
            ))}
          </div>
        )}
      </div>
      <SegmentedControl size="sm" className="justify-self-end" role="group" aria-label="View">
        {VIEWS.map(({ value, label, Icon }) => (
          <Tooltip key={value}>
            <TooltipTrigger
              render={
                <SegmentedControlItem aria-label={label} aria-pressed={view === value} data-pressed={view === value ? "" : undefined} onClick={() => onView(value)} />
              }
            >
              <Icon />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{label}</TooltipPopup>
          </Tooltip>
        ))}
      </SegmentedControl>
    </header>
  );
}

function Kbd({ className, children }: { className?: string; children: ReactNode }) {
  return <kbd className={cn("grid h-5 min-w-5 place-items-center rounded border px-1 font-sans text-muted-foreground text-xs", className)}>{children}</kbd>;
}
