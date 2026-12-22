import { Popover } from "@base-ui/react/popover";
import { Input } from "@/components/fluid/input";
import { SizeProvider, typeClass, useSize } from "@/lib/size-context";
import { useShape } from "@/lib/shape-context";
import {
  ArrowUpDownIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  ChevronDownIcon,
  FilePlusIcon,
  KanbanIcon,
  LayoutGridIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  Table2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { rowKey, type Database as Db, type DbLayout, type DbView, type Facets } from "../../../src/contracts.ts";
import { columns as allColumns, DEFAULT_SHOWN, valueOf, viewRows, type DbColumn, type DbRow } from "../../../src/database.ts";
import { api } from "../../api.ts";
import type { Plugin } from "../../feed.tsx";
import { AddBookmark } from "./add.tsx";
import { Board, Gallery, List } from "./cards.tsx";
import { Chart } from "./chart.tsx";
import { Timeline } from "./timeline.tsx";
import { useRows } from "./rows.ts";
import { Settings, SortPanel } from "./settings.tsx";
import { updateDatabase, useDatabasePage } from "./store.ts";
import { DatabaseTable } from "./table.tsx";
import { choices, type Context } from "./values.tsx";
import { useDataTable, DataTableFilterChips, DataTableFilters, type ColumnDef } from "@/components/fluid/data-table";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export const LAYOUTS: { id: DbLayout; label: string; icon: LucideIcon }[] = [
  { id: "table", label: "Table", icon: Table2Icon },
  { id: "board", label: "Board", icon: KanbanIcon },
  { id: "gallery", label: "Gallery", icon: LayoutGridIcon },
  { id: "list", label: "List", icon: ListIcon },
  { id: "chart", label: "Chart", icon: ChartColumnIcon },
  { id: "timeline", label: "Timeline", icon: ChartGanttIcon },
];
export const layoutIcon = (layout: DbLayout) => LAYOUTS.find((l) => l.id === layout)!.icon;

// The platforms and tags every database shows, read once and again when tags change.
let plugins: Promise<Plugin[]> | undefined;
let facets: Promise<Facets["tags"]> | undefined;
addEventListener("bookmarkest:tags", () => (facets = undefined));
function useContext(): Context {
  const [ctx, setCtx] = useState<Context>({ plugins: [], tags: [] });
  useEffect(() => {
    let live = true;
    const read = () => {
      plugins ??= api("GET /api/plugins").catch(() => []);
      facets ??= api("GET /api/facets").then((f) => f.tags, () => []);
      void Promise.all([plugins, facets]).then(([p, t]) => live && setCtx({ plugins: p, tags: t }));
    };
    read();
    addEventListener("bookmarkest:tags", read);
    return () => {
      live = false;
      removeEventListener("bookmarkest:tags", read);
    };
  }, []);
  return ctx;
}

/** What every view gets: the database, its rows as the view shows them, and the ways to change either. */
export type ViewProps = {
  id: string;
  db: Db;
  view: DbView;
  rows: DbRow[]; // filtered and sorted
  all: DbRow[];
  columns: DbColumn[];
  shown: DbColumn[]; // the properties the view shows, in its order
  ctx: Context;
  loading: boolean;
  change(fn: (db: Db) => Db): void;
  changeView(patch: Partial<DbView> | ((v: DbView) => Partial<DbView>)): void;
  setValue(row: DbRow, column: DbColumn, value: unknown): void;
  open(row: DbRow): void;
  newPage(values?: Record<string, unknown>): void;
  remove(rows: DbRow[]): void;
};

/** The properties a view shows, in its order: its own pick, else for a table Name, Tags, Added and the database's own, and for
 * cards (board, gallery, list) the name alone, as cards already show what they are. */
export function shownColumns(columns: DbColumn[], view: DbView): DbColumn[] {
  const order = view.order ?? [];
  const sorted = [...order.flatMap((id) => columns.filter((c) => c.id === id)), ...columns.filter((c) => !order.includes(c.id))];
  const hidden = view.hidden ?? columns.filter((c) => (view.layout === "table" ? c.builtin && !DEFAULT_SHOWN.includes(c.id) : true)).map((c) => c.id);
  return sorted.filter((c) => c.id === "title" || !hidden.includes(c.id));
}

/** A bookmark row opens its post beside the page; a page row opens beside it too ("peek"), with a way to open it in full. */
export const openRow = (row: DbRow) =>
  row.kind === "bookmark"
    ? dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: row.bookmark.id }))
    : dispatchEvent(new CustomEvent("bookmarkest:peek-page", { detail: row.page.id }));

/** How a column filters in the chips row: by its options, its text, its numbers or its days. */
function filterKind(c: DbColumn, rows: DbRow[], ctx: Context): NonNullable<NonNullable<ColumnDef<DbRow>["meta"]>["filter"]> {
  if (c.type === "select" || c.type === "multi" || c.type === "checkbox")
    return { type: "options", options: choices(c, rows, ctx).map((o) => ({ value: o.value, label: o.label })) };
  if (c.type === "number") return "number";
  if (c.type === "date") return "date";
  return { type: "text" };
}

/**
 * A database: its views as tabs, the shown view's filters, sort and search, and the view itself. On its own page it fills
 * the page; in a document it is a block. With `only`, it shows that one view (a linked view in another page).
 */
export function Database({ id, only, embedded }: { id: string; only?: string; embedded?: boolean }) {
  const page = useDatabasePage(id);
  const db = page?.database;
  const ctx = useContext();
  const [current, setCurrent] = useState(only);
  const view = db?.views.find((v) => v.id === (only ?? current)) ?? db?.views[0];
  const { rows: all = NONE, loading, failed } = useRows(id, db);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  // Search, like the sort and filters, belongs to the view it was typed in.
  useEffect(() => {
    setSearch("");
    setSearching(false);
  }, [view?.id]);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  // A database of pages alone has no use for a post's platform, author or link: those columns come once it has bookmarks.
  const bookmarks = !!db && (db.sources.length > 0 || db.items.length > 0 || all.some((r) => r.kind === "bookmark"));
  const columns = useMemo(() => (db ? allColumns(db).filter((c) => bookmarks || !c.bookmarkOnly) : []), [db?.properties, bookmarks]);
  const rows = useMemo(() => (view ? viewRows(all, view, search) : []), [all, view, search]);

  const change = (fn: (db: Db) => Db) => updateDatabase(id, fn);
  // A patch, or a function of the view as it is when the change is saved (made again on a newer copy after a conflict).
  const changeView = (patch: Partial<DbView> | ((v: DbView) => Partial<DbView>)) =>
    view && change((d) => ({ ...d, views: d.views.map((v) => (v.id === view.id ? { ...v, ...(typeof patch === "function" ? patch(v) : patch) } : v)) }));

  // The chips row edits the view's filters through a table that has no rows of its own.
  const filterColumns = useMemo<ColumnDef<DbRow>[]>(
    // A pill names its property in at most 32 letters, so a long name can't stretch the row.
    () => columns.map((c) => ({ id: c.id, accessorFn: (r: DbRow) => valueOf(r, c.id), enableColumnFilter: true, meta: { label: short(c.name), filter: filterKind(c, all, ctx) } })),
    [columns, all, ctx],
  );
  const bar = useDataTable<DbRow>({
    data: NONE,
    columns: filterColumns,
    manualFiltering: true,
    state: { columnFilters: (view?.filters ?? []) as never },
    onColumnFiltersChange: (next) => {
      const filters = typeof next === "function" ? next((view?.filters ?? []) as never) : next;
      changeView({ filters: filters as DbView["filters"] });
    },
  });

  if (page === null) return <p className="py-6 text-muted-foreground text-sm">This database was deleted.</p>;
  if (!db || !view || !page)
    return (
      <div className="grid gap-2 py-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );

  // An app around these views may show the row's properties its own way instead: it cancels the event.
  const open = (row: DbRow) =>
    (!db.properties.length || dispatchEvent(new CustomEvent("bookmarkest:open-row", { detail: { database: id, row: row.key }, cancelable: true }))) && openRow(row);
  const setValue = (row: DbRow, column: DbColumn, value: unknown) => {
    if (column.id === "tags" && row.kind === "bookmark") {
      void api("PATCH /api/bookmarks/:id", { id: row.bookmark.id, body: { tags: value as string[] } });
      return;
    }
    if (column.id === "title" && row.kind === "page") {
      void api("PATCH /api/pages/:id", { id: row.page.id, body: { title: String(value ?? "") } });
      return;
    }
    if (column.builtin) return;
    // A new option typed into a select or multi becomes one of the property's options.
    // Options are names, so a long paste is cut to the 200 characters one may have.
    if (column.type === "select" || column.type === "multi") value = Array.isArray(value) ? value.map((v) => String(v).slice(0, 200)) : typeof value === "string" ? value.slice(0, 200) : value;
    const typed = column.type === "select" || column.type === "multi" ? [value].flat().filter((v): v is string => typeof v === "string" && !!v) : [];
    change((d) => ({
      ...d,
      properties: d.properties.map((p) =>
        p.id === column.id && typed.some((v) => !p.options?.some((o) => o.value === v))
          ? { ...p, options: [...(p.options ?? []), ...typed.filter((v) => !p.options?.some((o) => o.value === v)).map((v, i) => ({ value: v, color: COLORS[((p.options?.length ?? 0) + i) % COLORS.length] }))] }
          : p,
      ),
      values: { ...d.values, [row.key]: { ...d.values[row.key], [column.id]: value === undefined || (Array.isArray(value) && !value.length) ? null : (value as never) } },
    }));
  };
  const newPage = (values?: Record<string, unknown>) =>
    void api("POST /api/pages", { body: { parentId: id } }).then((p) => {
      if (values && Object.keys(values).length) change((d) => ({ ...d, values: { ...d.values, [rowKey("page", p.id)]: values as never } }));
      // Opened beside the database only while it is still on screen: by now the person may be elsewhere.
      if (alive.current) dispatchEvent(new CustomEvent("bookmarkest:peek-page", { detail: p.id }));
    });
  const remove = (list: DbRow[]) => {
    const pages = list.flatMap((r) => (r.kind === "page" ? [r.page.id] : []));
    const marks = list.flatMap((r) => (r.kind === "bookmark" ? [r] : []));
    if (marks.length)
      change((d) => {
        const gone = new Set(marks.map((r) => r.bookmark.id));
        const sourced = marks.filter((r) => !r.manual).map((r) => r.bookmark.id);
        const values = Object.fromEntries(Object.entries(d.values).filter(([k]) => !list.some((r) => r.key === k)));
        return { ...d, items: d.items.filter((b) => !gone.has(b)), removed: [...new Set([...(d.removed ?? []), ...sourced])], values };
      });
    for (const p of pages) void api("DELETE /api/pages/:id", { id: p }).catch(() => {});
  };
  const props: ViewProps = {
    id,
    db,
    view,
    rows,
    all,
    columns,
    shown: shownColumns(columns, view),
    ctx,
    loading,
    change,
    changeView,
    setValue,
    open,
    newPage,
    remove,
  };
  const addView = (layout: DbLayout) => {
    const made: DbView = { id: crypto.randomUUID(), name: LAYOUTS.find((l) => l.id === layout)!.label, layout };
    if (layout === "chart") made.chart = { type: "bar", x: columns.find((c) => c.type === "select" || c.type === "multi")?.id ?? "platform" };
    change((d) => ({ ...d, views: [...d.views, made] }));
    setCurrent(made.id);
  };

  const Body = { table: DatabaseTable, board: Board, gallery: Gallery, list: List, chart: Chart, timeline: Timeline }[view.layout];
  return (
    <div className="database group/db grid min-w-0 gap-1" data-database={id}>
      {/* On a phone the views take a line of their own above the tools, which would leave them no room. */}
      <div className="flex min-w-0 items-center gap-1 border-b pb-1 max-sm:flex-wrap">
        <div className="flex min-w-0 flex-1 items-center max-sm:basis-full gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {(only ? [view] : db.views).map((v) => {
            const Icon = layoutIcon(v.layout);
            return (
              <button
                key={v.id}
                type="button"
                data-active={v.id === view.id || undefined}
                title={v.name}
                className="flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-md px-2 text-muted-foreground text-sm hover:bg-accent hover:text-foreground data-active:bg-accent data-active:font-medium data-active:text-foreground"
                onClick={() => setCurrent(v.id)}
              >
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{v.name || "Untitled"}</span>
              </button>
            );
          })}
          {!only && (
            <DropdownMenu>
              <DropdownTrigger render={<Button variant="ghost" size="icon-compact" aria-label="Add a view" title="Add a view" className="text-muted-foreground" />}>
                <PlusIcon />
              </DropdownTrigger>
              <DropdownContent align="start" className="w-44">
                {LAYOUTS.map((l, i) => (
                  <MenuItem key={l.id} index={i} icon={l.icon} label={l.label} onSelect={() => addView(l.id)} />
                ))}
              </DropdownContent>
            </DropdownMenu>
          )}
        </div>
        {/* In another page the tools wait for the pointer, as the page around them is for reading. */}
        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5 max-sm:ms-auto",
            embedded && !search && !view.filters?.length && !view.sort?.length && "opacity-0 transition-opacity focus-within:opacity-100 group-hover/db:opacity-100 pointer-coarse:opacity-100 has-[[data-popup-open]]:opacity-100",
          )}
        >
          <DataTableFilters table={bar} size="compact" />
          <Panel label="Sort" icon={ArrowUpDownIcon} active={!!view.sort?.length}>
            <SortPanel {...props} />
          </Panel>
          {searching || search ? (
            <Input
              size="compact"
              autoFocus
              value={search}
              placeholder="Search…"
              aria-label="Search this view"
              className="w-40"
              onChange={(e) => setSearch(e.target.value)}
              onBlur={() => setSearching(false)}
              onKeyDown={(e) => e.key === "Escape" && (setSearch(""), setSearching(false))}
            />
          ) : (
            <Button variant="ghost" size="icon-compact" aria-label="Search this view" title="Search" className="text-muted-foreground" onClick={() => setSearching(true)}>
              <SearchIcon />
            </Button>
          )}
          <Panel label="View settings" icon={SlidersHorizontalIcon} wide>
            <Settings {...props} onDeleted={() => setCurrent(undefined)} onDuplicated={setCurrent} />
          </Panel>
          <NewButton {...props} />
        </div>
      </div>
      {/* This view's own sort and filters, as pills: each view keeps its own, so switching views shows the next one's. */}
      {(!!view.sort?.length || !!view.filters?.length) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 py-0.5">
          {!!view.sort?.length && <SortChip {...props} />}
          {!!view.sort?.length && !!view.filters?.length && <span aria-hidden className="h-4 w-px shrink-0 bg-border" />}
          <DataTableFilterChips table={bar} size="compact" />
        </div>
      )}
      {failed && <p className="text-muted-foreground text-xs">A source couldn't be read; its bookmarks are left out until it can.</p>}
      <div className="min-w-0">
        <Body key={view.id} {...props} />
      </div>
    </div>
  );
}
const NONE: DbRow[] = [];
const COLORS = ["blue", "green", "orange", "purple", "pink", "teal", "yellow", "red", "gray"] as const;

const short = (name: string, max = 32) => (name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name);

/** "Sort Name ↑, Added ↓ ×" among the pills, shaped as a filter chip: the value opens the sort panel, × clears this view's sort. */
function SortChip(props: ViewProps) {
  const { view, columns, changeView } = props;
  const size = useSize("compact");
  const shape = useShape();
  const part = "inline-flex h-full cursor-pointer items-center rounded-[5px] outline-none hover:bg-active aria-expanded:bg-active focus-visible:ring-1 focus-visible:ring-[color:var(--focus-ring,#6B97FF)]";
  const label = (view.sort ?? []).map((s) => `${short(columns.find((c) => c.id === s.id)?.name ?? s.id, 24)} ${s.desc ? "↓" : "↑"}`).join(", ");
  return (
    <span className={cn("inline-flex max-w-80 items-center border border-border p-0.5 text-muted-foreground", size.control, size.text, shape.input)}>
      <span className="whitespace-nowrap pl-1.5 text-foreground">Sort</span>
      <Popover.Root>
        <Popover.Trigger render={<button type="button" aria-label={`Sorted by ${label}`} className={cn(part, "min-w-0 px-1")} />}>
          <span className="truncate">{label}</span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="start" className="z-50">
            <Popover.Popup className={cn("w-72 rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg outline-none", typeClass("body", "compact"))}>
              <SizeProvider size="compact">
                <SortPanel {...props} />
              </SizeProvider>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <button type="button" aria-label="Remove sort" title="Remove sort" onClick={() => changeView({ sort: undefined })} className={cn(part, "w-6 justify-center hover:text-foreground")}>
        <XIcon size={size.icon} strokeWidth={1.5} />
      </button>
    </span>
  );
}

/** A toolbar button that opens a panel under it. */
export function Panel({ label, icon: Icon, active, wide, children }: { label: string; icon: LucideIcon; active?: boolean; wide?: boolean; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        render={<Button variant="ghost" size="icon-compact" aria-label={label} title={label} className={cn("text-muted-foreground", active && "text-brand")} />}
      >
        <Icon />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-50">
          <Popover.Popup
            className={cn(
              "max-h-[min(36rem,var(--available-height))] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg outline-none",
              // Rows, labels and controls share one step of the size ladder, so text and heights line up.
              typeClass("body", "compact"),
              wide ? "w-80" : "w-72",
            )}
          >
            <SizeProvider size="compact">{children}</SizeProvider>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** New: a page in the database (opened beside it), or, from its menu, a bookmark from the library. */
function NewButton(props: ViewProps) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="ms-1 flex">
      <Button size="compact" className="rounded-e-none" onClick={() => props.newPage()}>
        New
      </Button>
      <DropdownMenu>
        <DropdownTrigger render={<Button size="compact" aria-label="More to add" className="rounded-s-none border-s border-foreground/10 px-1.5" />}>
          <ChevronDownIcon />
        </DropdownTrigger>
        <DropdownContent align="end" className="w-52">
          <MenuItem index={0} icon={FilePlusIcon} label="New page" onSelect={() => props.newPage()} />
          <MenuItem index={1} icon={PlusIcon} label="Add a bookmark…" onSelect={() => setAdding(true)} />
        </DropdownContent>
      </DropdownMenu>
      <AddBookmark open={adding} onOpenChange={setAdding} db={props.db} onAdd={(ids) => props.change((d) => ({ ...d, items: [...d.items, ...ids.filter((i) => !d.items.includes(i))], removed: d.removed?.filter((r) => !ids.includes(r)) }))} />
    </div>
  );
}

