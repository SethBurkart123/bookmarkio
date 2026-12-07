import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnFiltersState, ColumnOrderState, ColumnPinningState, ColumnSizingState, VisibilityState } from "@tanstack/react-table";
import type { RenderedBookmark } from "../src/contracts.ts";
import type { TimelineProps } from "./feed.tsx";
import { ownCollections, PlatformIcon, type Single } from "./filters.tsx";
import { card, date } from "./grid.tsx";
import { TagPill } from "./tags.tsx";
import { typing } from "./keys.ts";
import { navigate, useNav } from "./url.ts";
import {
  DataTable,
  DataTableFilterChips,
  DataTableFilters,
  DataTableViewOptions,
  ROW_HEIGHT,
  useDataTable,
  type ColumnDef,
  type DataTableFilterValue,
  type DataTableInstance,
} from "@/components/fluid/data-table";
import { cn } from "@/lib/utils";

const NEAR_END = 1200; // px from the bottom at which the next page loads
const STEPS: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
const SORTS = ["title", "author", "posted", "saved"] as const; // the columns the server sorts by
// Dropped in this order as the table narrows (it narrows when the reading pane opens).
const DROPS: [column: string, below: number][] = [
  ["tags", 900],
  ["collections", 760],
  ["author", 560],
];
const LAYOUT = "bookmarkest.table.v1"; // the reader's column order, widths, hidden and frozen columns, and wrapped text
type Layout = { order?: ColumnOrderState; sizing?: ColumnSizingState; hidden?: VisibilityState; pinning?: ColumnPinningState; lines?: Record<string, 1 | 2 | "wrap"> };
const savedLayout = (): Layout => {
  try {
    return JSON.parse(localStorage.getItem(LAYOUT) ?? "{}");
  } catch {
    return {};
  }
};
const DATE: Partial<ColumnDef<RenderedBookmark>> = {
  size: 112,
  sortDescFirst: true, // newest first, so a click on the default order flips it
  meta: { className: "text-right tabular-nums" },
  cell: ({ getValue }) => date(getValue() as string),
};
// The chips edit the address's filters, which the sidebar and the search set too: platforms and collections (any of them),
// tags (every one), an author. A chip just added has no value to put there yet, so it waits in the table until it has one.
type Chip = Exclude<DataTableFilterValue, string>;
const byAuthor = (query: string): Chip => ({ kind: "text", op: "is", query });
function toChips(filters: Single[]) {
  const scopes = filters.flatMap((f) => (f.plugin && !f.author ? [f.collection ? `${f.plugin}/${f.collection}` : f.plugin] : []));
  const tags = filters.flatMap((f) => f.tag ?? []);
  const author = filters.find((f) => f.author)?.author;
  const chips: ColumnFiltersState = [];
  if (scopes.length) chips.push({ id: "platform", value: { kind: "options", values: scopes } });
  if (tags.length) chips.push({ id: "tags", value: { kind: "options", values: tags } });
  if (author) chips.push({ id: "author", value: byAuthor(author) });
  return chips;
}
function toFilters(chips: ColumnFiltersState, old: Single[]): Single[] {
  return chips.flatMap(({ id, value }) => {
    const chip = value as Chip;
    if (chip.kind === "options")
      return chip.values.map((v) => {
        if (id === "tags") return { tag: v };
        const [plugin, ...collection] = v.split("/"); // plugin ids have no "/"; collection names may
        return collection.length ? { plugin, collection: collection.join("/") } : { plugin };
      });
    // A creator picked in the sidebar names its platform too; that pick stays while the name does.
    if (chip.kind === "text" && chip.query) return [old.find((f) => f.author === chip.query) ?? { author: chip.query }];
    return [];
  });
}

/** The saved order, with each column added since placed after the one it follows by default. */
const ordered = (order: ColumnOrderState, ids: string[]) => ids.reduce((o, id, i) => (o.includes(id) ? o : o.toSpliced(o.indexOf(ids[i - 1]!) + 1, 0, id)), order);

/** The library as rows, a sibling of the feed's Timeline: the same loaded items, selection and paging. */
export function BookmarkTable({ t, edits, selected, marks, facets, platform, onSelect, onClick, onTag, sort, onSort, children }: TimelineProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  const [layout] = useState(savedLayout);
  const [hidden, setHidden] = useState<VisibilityState>({ saved: false, ...layout.hidden });
  const { filters } = useNav();
  const [drafts, setDrafts] = useState<ColumnFiltersState>([]);
  const chips = toChips(filters);
  const columnFilters = [...chips, ...drafts.filter((d) => !chips.some((c) => c.id === d.id))];
  const data = useMemo(() => t.items.map((b) => (edits[b.id] ? { ...b, ...edits[b.id] } : b)), [t.items, edits]);
  // Cells read these through a ref, so the columns stay the same objects and the table keeps its layout across renders.
  const live = useRef({ platform, marks, onTag });
  live.current = { platform, marks, onTag };
  // A header renders with TanStack's own table; the menus need useDataTable's, which adds filters and wrapping.
  const view = useRef<DataTableInstance<RenderedBookmark>>(null);

  const columns = useMemo<ColumnDef<RenderedBookmark>[]>(
    () => [
      {
        id: "platform",
        header: () => null,
        accessorFn: (b) => b.plugin,
        size: 40,
        enableResizing: false,
        enableHiding: false,
        enableSorting: false,
        enableColumnFilter: true,
        meta: {
          label: "Platform",
          filter: {
            type: "options",
            options: (facets?.plugins ?? []).flatMap((p) => [
              { value: p.id, label: p.name },
              ...ownCollections(p).map((c) => ({ value: `${p.id}/${c.name}`, label: `${p.name} › ${c.name}` })),
            ]),
          },
        },
        cell: ({ row }) => live.current.platform && <PlatformIcon plugin={live.current.platform(row.original.plugin)} />,
      },
      {
        id: "title",
        header: "Title",
        accessorFn: (b) => b.title ?? b.text.trimStart().split("\n")[0],
        enableHiding: false,
        meta: { className: "w-full", lines: 1 },
        cell: ({ row, getValue }) => {
          const src = card(row.original).src;
          return (
            <span className="flex items-center gap-2.5">
              {src && <img src={src} alt="" loading="lazy" decoding="async" className="h-5 w-8 shrink-0 rounded-sm bg-muted object-cover outline outline-border -outline-offset-1" />}
              <Text>{getValue() as string}</Text>
            </span>
          );
        },
      },
      {
        id: "author",
        header: "Author",
        accessorFn: (b) => b.author ?? "",
        size: 160,
        enableColumnFilter: true,
        meta: { lines: 1, filter: "text" },
        cell: ({ row, getValue }) => {
          const { avatar, icon } = card(row.original);
          return (
            <span className="flex items-center gap-2">
              {(avatar ?? icon) && (
                <img src={avatar ?? icon} alt="" loading="lazy" decoding="async" className={cn("size-4 shrink-0 bg-muted object-cover", avatar ? "rounded-full" : "rounded-sm")} />
              )}
              <Text>{getValue() as string}</Text>
            </span>
          );
        },
      },
      {
        id: "collections",
        header: "Collections",
        accessorFn: (b) => b.collections.join(", "),
        size: 160,
        enableSorting: false,
        meta: { lines: 1 },
      },
      {
        id: "tags",
        header: "Tags",
        accessorFn: (b) => b.tags.join(", "),
        size: 200,
        enableSorting: false,
        enableColumnFilter: true,
        meta: { filter: { type: "options", all: true, options: (facets?.tags ?? []).map((t) => t.name) } },
        cell: ({ row }) => (
          <span className="flex gap-1 overflow-hidden">
            {row.original.tags.map((tag) => (
              <TagPill key={tag} name={tag} style={live.current.marks[tag]} onClick={() => live.current.onTag(tag)} />
            ))}
          </span>
        ),
      },
      { id: "posted", header: "Posted", accessorFn: (b) => b.createdAt ?? b.savedAt, ...DATE },
      { id: "saved", header: "Saved", accessorFn: (b) => b.savedAt, ...DATE },
      {
        id: "options",
        header: () => (
          <span className="flex justify-end">
            <DataTableFilters table={view.current!} size="compact" />
            <DataTableViewOptions table={view.current!} size="compact" />
          </span>
        ),
        size: 72,
        enableResizing: false,
        enableHiding: false,
        meta: { className: "py-0" },
      },
    ],
    [facets], // the filters' options
  );

  const auto = Object.fromEntries(DROPS.filter(([, below]) => width < below).map(([id]) => [id, false]));
  const sorting = [{ id: sort.sort ?? "posted", desc: sort.dir !== "asc" }]; // the server's default: newest posted first
  const table = useDataTable({
    data,
    columns,
    getRowId: (b) => b.id,
    // The server pages, sorts and filters; doing any of it here would only cover the part loaded.
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    enableSortingRemoval: true,
    enableMultiRowSelection: false,
    defaultColumn: { enableColumnFilter: false },
    initialState: {
      columnOrder: ordered(layout.order ?? [], columns.map((c) => c.id!)),
      columnSizing: layout.sizing ?? {},
      columnPinning: layout.pinning ?? { left: [], right: [] },
    },
    state: {
      rowSelection: selected ? { [selected]: true } : {},
      columnVisibility: { ...auto, ...hidden, platform: !!platform },
      sorting,
      columnFilters,
    },
    onColumnFiltersChange: (next) => {
      const set = typeof next === "function" ? next(columnFilters) : next;
      setDrafts(set.filter((c) => !toFilters([c], []).length).map((c) => (c.id === "author" ? { id: c.id, value: byAuthor("") } : c)));
      navigate({ filters: toFilters(set, filters), post: undefined }, "replace");
    },
    onSortingChange: (next) => {
      const [by] = typeof next === "function" ? next(sorting) : next;
      const id = SORTS.find((s) => s === by?.id);
      onSort(id ? { sort: id, dir: by!.desc ? "desc" : "asc" } : {});
    },
    onColumnVisibilityChange: (next) => setHidden((old) => (typeof next === "function" ? next(old) : next)),
  });

  view.current = table;
  useEffect(() => {
    for (const [id, lines] of Object.entries(layout.lines ?? {})) table.setColumnLines(id, lines, false);
  }, []);
  const { columnOrder, columnSizing, columnPinning: pinning } = table.getState();
  const lines = table.columnLines;
  useEffect(() => {
    if (data.length === 0) return; // widths read off the loading skeletons are a guess, not the reader's
    try {
      localStorage.setItem(LAYOUT, JSON.stringify({ order: columnOrder, sizing: columnSizing, hidden, pinning, lines } satisfies Layout));
    } catch {}
  }, [columnOrder, columnSizing, hidden, pinning, lines, data.length]);

  const viewport = () => box.current?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
  const loadNear = () => {
    const v = viewport();
    if (v && v.scrollHeight - v.scrollTop - v.clientHeight < NEAR_END) t.more();
  };
  useEffect(loadNear);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => void viewport()?.scrollTo({ top: 0 }), [t.key]);

  const keys = useRef<(e: KeyboardEvent) => void>(null);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const step = STEPS[e.key];
    if ((!step && e.key !== "o") || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
    if (e.key.startsWith("Arrow") && el !== document.body && !box.current!.contains(el)) return; // arrows scroll the reading pane when focus is there
    e.preventDefault();
    const open = data.find((b) => b.id === selected);
    if (!step) return void (open && Object.assign(document.createElement("a"), { href: open.url, target: "_blank", rel: "noreferrer" }).click());
    const j = Math.min(Math.max(data.findIndex((b) => b.id === selected) + step, 0), data.length - 1);
    const v = viewport();
    if (j < 0 || !v) return;
    // Rows sit under the sticky header, so they have the box less its height.
    // shortcut: assumes unwrapped rows; with Wrap text on, a far step can land a row partly out of view.
    const y = j * ROW_HEIGHT;
    const room = v.clientHeight - v.querySelector("thead")!.offsetHeight;
    if (y < v.scrollTop) v.scrollTop = y;
    else if (y + ROW_HEIGHT > v.scrollTop + room) v.scrollTop = y + ROW_HEIGHT - room;
    onSelect(data[j]!.id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current!(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  let body: ReactNode = children;
  if (data.length > 0 || !t.done)
    body = <DataTable table={table} fill resizeColumns reorderColumns loading={data.length === 0} onRowClick={(row) => onClick(row.id)} />;
  return (
    <div
      ref={box}
      onScrollCapture={loadNear}
      className={cn(
        "flex h-full min-w-0 flex-col",
        // The feed's row marks: the sidebar's selected surface, and half of it on hover; square, like the feed's rows.
        "[&_[data-slot=selection-fill]]:rounded-none! [&_[data-slot=selection-fill]]:bg-sidebar-accent",
        "[&_.table-row-highlight]:rounded-none! [&_.table-row-highlight]:bg-sidebar-accent/50",
        // The fills spring to a new width when the table narrows; held to the box, they can't overflow it for those frames
        // (the scroll area would keep a sideways scrollbar from them).
        "[&_[data-slot=selection-fill]]:max-w-full [&_.table-row-highlight]:max-w-full",
        // Edge fades for sideways scrolling, which this table doesn't do; they tinted the ends of the marked rows.
        "[&_.ff-fade-l]:hidden [&_.ff-fade-r]:hidden",
      )}
    >
      <DataTableFilterChips table={table} size="compact" className="px-3 py-2" />
      {body}
    </div>
  );
}

/** A cell's text: cut short on one line, or wrapped when the column wraps (the cell sets which). */
const Text = ({ children }: { children: string }) => <span className="min-w-0 overflow-hidden text-ellipsis">{children}</span>;
