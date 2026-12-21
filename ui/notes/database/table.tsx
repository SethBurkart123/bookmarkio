import { ChevronRightIcon, ExternalLinkIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ColumnOrderState, ColumnSizingState, SortingState, VisibilityState } from "@tanstack/react-table";
import { colorOf, groupRows, valueOf, type DbColumn, type DbRow } from "../../../src/database.ts";
import { card } from "../../card.ts";
import { PlatformIcon } from "../../filters.tsx";
import { PageIcon } from "../backlinks.tsx";
import { openPage } from "../pages.ts";
import type { ViewProps } from "./database.tsx";
import { choices, columnIcon, GroupLabel, Value, type Context } from "./values.tsx";
import { DataTable, rowActionsColumn, useDataTable, type ColumnDef, type DataTableEditor } from "@/components/fluid/data-table";
import { MenuItem } from "@/components/fluid/menu-item";
import { cn } from "@/lib/utils";

/** A row's name as shown: blank or whitespace-only names read "Untitled". */
export const rowName = (row: DbRow) => String(valueOf(row, "title") ?? "").trim() || "Untitled";

/** A row's name with what it is: the post's platform (and picture), or the page's icon. */
export function RowTitle({ row, ctx, className, lines = 1 }: { row: DbRow; ctx: Context; className?: string; lines?: 1 | 2 | "wrap" }) {
  // The table's text fitting reaches the name itself: one line, two, or all of it.
  const fit = lines === 1 ? "truncate" : lines === 2 ? "line-clamp-2 break-words" : "whitespace-normal break-words";
  const align = lines === 1 ? "items-center" : "items-start";
  if (row.kind === "page")
    return (
      <span className={cn("flex min-w-0 gap-2", align, className)}>
        <PageIcon page={row.page} />
        <span className={cn("min-w-0 font-medium", fit)}>{rowName(row)}</span>
      </span>
    );
  const b = row.bookmark;
  const plugin = ctx.plugins.find((p) => p.id === b.plugin) ?? { id: b.plugin, name: b.plugin };
  return (
    <span className={cn("flex min-w-0 gap-2", align, className)}>
      <PlatformIcon plugin={plugin} post={b} />
      <span className={cn("min-w-0 font-medium", fit)}>{rowName(row)}</span>
    </span>
  );
}

/** How a column's cells edit: the database's own properties by their type, and a bookmark's tags. */
function editorOf(c: DbColumn, rows: DbRow[], ctx: Context): DataTableEditor | undefined {
  // A post's tags read as the library shows them; they change on the post itself.
  if (c.builtin) return undefined;
  // Empty cells stay empty, as in the library's table, rather than each asking to be filled.
  switch (c.type) {
    case "text": return { type: "text", placeholder: "" };
    case "url": return { type: "text", link: true, placeholder: "" };
    case "number": return { type: "number", placeholder: "" };
    case "date": return { type: "date", placeholder: "" };
    case "select": return { type: "select", options: choices(c, rows, ctx).map((o) => ({ value: o.value, label: o.label, color: o.color })) };
    case "multi": return { type: "tags", options: choices(c, rows, ctx).map((o) => o.value), creatable: true, placeholder: "" };
  }
}

/** The rows matching a conditional colour, tinted: the table has no hook per row and the app's policy allows no style
 * element, so each drawn row gets its colour set on it after every render. */
export function RowColors({ rows, view }: Pick<ViewProps, "rows" | "view">) {
  // The rows this view draws: the ones inside its own box, not another view of the same database elsewhere on the page.
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = anchor.current!.parentElement!;
    const any = !!view.colors?.length;
    const colors = new Map(any ? rows.map((r) => [r.key, colorOf(r, view.colors)]) : []);
    const paintOne = (el: HTMLElement) => {
      const color = colors.get(el.dataset.rowId!);
      if (color) el.style.setProperty("--row-tint", `var(--tag-${color})`);
      else if (el.style.getPropertyValue("--row-tint")) el.style.removeProperty("--row-tint");
    };
    for (const el of root.querySelectorAll<HTMLElement>("[data-row-id]")) paintOne(el);
    if (!any) return;
    // Rows drawn later (scrolled into view, a group unfolded) get theirs as they come, one by one rather than all again.
    const watch = new MutationObserver((records) => {
      for (const r of records)
        for (const node of r.addedNodes)
          if (node instanceof HTMLElement) {
            if (node.dataset.rowId) paintOne(node);
            for (const el of node.querySelectorAll<HTMLElement>("[data-row-id]")) paintOne(el);
          }
    });
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [rows, view.colors]);
  return <span ref={anchor} hidden />;
}

// A table's cells take a row's colour only in a view with colour rules.
const CELL_TINT = "[&_tr[data-row-id]>td]:bg-[color-mix(in_oklab,var(--row-tint,transparent)_16%,transparent)]";
/** The class that colours a table's cells by the view's colour rules, if it has any. */
export const tinted = (view: { colors?: unknown[] }) => (view.colors?.length ? CELL_TINT : undefined);
// A card's or a list row's own background, in its row's colour when a rule gives it one.
export const CARD_BG = "bg-[color-mix(in_oklab,var(--row-tint,var(--color-card))_16%,var(--color-card))]";
export const ROW_BG = "bg-[color-mix(in_oklab,var(--row-tint,transparent)_16%,transparent)]";

/** The table layout: one table, or one per group under its heading (a row with several values shows under each). */
export function DatabaseTable(props: ViewProps) {
  const { view, columns, changeView } = props;
  const group = view.group ? columns.find((c) => c.id === view.group) : undefined;
  const groups = useMemo(() => groupRows(props.rows, group, view.hiddenGroups), [props.rows, group, view.hiddenGroups]);
  const collapsed = new Set(view.collapsed ?? []);
  const fold = (key: string) => changeView({ collapsed: collapsed.has(key) ? [...collapsed].filter((k) => k !== key) : [...collapsed, key] });
  return (
    <div className={tinted(view)}>
      <RowColors {...props} />
      {!group ? (
        <Table {...props} rows={props.rows} />
      ) : (
        groups.map(({ key, rows }) => (
          <section key={key} className="mt-4 first:mt-1">
            <button type="button" className="flex items-center gap-1.5 rounded-md px-1 py-1 text-sm hover:bg-accent" onClick={() => fold(key)} aria-expanded={!collapsed.has(key)}>
              <ChevronRightIcon className={cn("size-4 text-muted-foreground transition-transform", !collapsed.has(key) && "rotate-90")} />
              <GroupLabel column={group} value={key} ctx={props.ctx} />
              <span className="text-muted-foreground tabular-nums">{rows.length}</span>
            </button>
            {!collapsed.has(key) && <Table {...props} rows={rows} groupValue={{ column: group, key }} />}
          </section>
        ))
      )}
    </div>
  );
}

/** The value a new page in a group starts with, so it lands in that group. */
export function groupStart(column: DbColumn, key: string): Record<string, unknown> | undefined {
  if (column.builtin || !key) return undefined;
  // A date group is a month ("2026-01"): a new page in it starts on that month's first day.
  const value =
    column.type === "multi" ? [key] : column.type === "checkbox" ? key === "true" : column.type === "number" ? Number(key) : column.type === "date" && /^\d{4}-\d{2}$/.test(key) ? `${key}-01` : key;
  return { [column.id]: value };
}

function Table(props: ViewProps & { groupValue?: { column: DbColumn; key: string } }) {
  const { view, columns, shown, ctx, all, rows, changeView, setValue } = props;
  const visible = new Set(shown.map((c) => c.id));
  const defs = useMemo<ColumnDef<DbRow>[]>(
    () => [
      ...columns.map(
        (c): ColumnDef<DbRow> => ({
          id: c.id,
          header: c.name,
          accessorFn: (r) => valueOf(r, c.id),
          size: c.id === "title" ? 320 : c.type === "checkbox" ? 90 : c.type === "date" ? 130 : 180,
          enableHiding: c.id !== "title",
          sortingFn: "auto",
          meta: {
            label: c.name,
            icon: columnIcon(c),
            lines: view.lines?.[c.id] ?? 1,
            editor: editorOf(c, all, ctx),
            className: c.type === "number" ? "text-right tabular-nums" : undefined,
          },
          cell: ({ row, getValue, table, column }) =>
            c.id === "title" ? (
              <RowTitle row={row.original} ctx={ctx} lines={(table as { columnLines?: Record<string, 1 | 2 | "wrap"> }).columnLines?.[column.id] ?? column.columnDef.meta?.lines ?? 1} />
            ) : (
              <Value column={c} value={getValue()} ctx={ctx} onToggle={c.type === "checkbox" && !c.builtin ? (v) => setValue(row.original, c, v) : undefined} />
            ),
        }),
      ),
      rowActionsColumn<DbRow>((row) => (
        <>
          {row.original.kind === "page" ? (
            <MenuItem index={0} icon={ExternalLinkIcon} label="Open as page" onSelect={() => openPage((row.original as Extract<DbRow, { kind: "page" }>).page.id)} />
          ) : (
            <MenuItem index={0} icon={ExternalLinkIcon} label="Open link" onSelect={() => open((row.original as Extract<DbRow, { kind: "bookmark" }>).bookmark.url, "_blank", "noreferrer")} />
          )}
          <MenuItem
            index={1}
            icon={Trash2Icon}
            destructive
            label={row.original.kind === "page" ? "Delete page" : "Remove from database"}
            onSelect={() => props.remove([row.original])}
          />
        </>
      )),
    ],
    [columns, all, ctx, view.lines],
  );
  const columnVisibility: VisibilityState = Object.fromEntries(columns.map((c) => [c.id, visible.has(c.id)]));
  const sorting: SortingState = view.sort ?? [];
  // Every column, the shown ones first in the view's order: the table keeps hidden ones in its order too, and a partial order it would complete.
  const order: ColumnOrderState = ["title", ...shown.map((c) => c.id).filter((id) => id !== "title"), ...columns.filter((c) => !visible.has(c.id)).map((c) => c.id), "actions"];
  const [sizing, setSizing] = useState<ColumnSizingState>(view.widths ?? {});
  const table = useDataTable<DbRow>({
    data: rows,
    columns: defs,
    getRowId: (r) => r.key,
    // The rows come filtered and sorted (by the view, the same rules the AI connection reads); the table only draws them.
    manualSorting: true,
    manualFiltering: true,
    manualPagination: true,
    enableSortingRemoval: true,
    enableColumnPinning: false,
    initialState: { columnSizing: view.widths ?? {} },
    state: { columnVisibility, sorting, columnOrder: order, columnSizing: sizing },
    onSortingChange: (next) => changeView({ sort: typeof next === "function" ? next(sorting) : next }),
    onColumnVisibilityChange: (next) => {
      const now = typeof next === "function" ? next(columnVisibility) : next;
      changeView({ hidden: columns.filter((c) => now[c.id] === false).map((c) => c.id) });
    },
    onColumnOrderChange: (next) => {
      const now = (typeof next === "function" ? next(order) : next).filter((id) => id !== "actions");
      if (now.join() !== order.filter((id) => id !== "actions").join()) changeView({ order: now });
    },
    onColumnSizingChange: (next) => setSizing((old) => (typeof next === "function" ? next(old) : next)),
  });
  // A column's text fitting chosen from its menu is saved with the view, so it is there when the view opens again.
  const chosen = (table as { columnLines?: Record<string, 1 | 2 | "wrap"> }).columnLines;
  useEffect(() => {
    if (!chosen) return;
    const next = { ...view.lines, ...chosen };
    if (JSON.stringify(next) !== JSON.stringify(view.lines ?? {})) changeView({ lines: next });
  }, [chosen]);
  // A drag of a column's edge is saved once it ends, not at every pixel.
  const resizing = table.getState().columnSizingInfo.isResizingColumn;
  const last = useRef<string | false>(false);
  useEffect(() => {
    if (!resizing && last.current) changeView({ widths: { ...view.widths, ...sizing } });
    last.current = resizing;
  }, [resizing]);
  // More rows than fit in that box: below it, every row is drawn and the page scrolls them.
  const tall = rows.length * 37 > 640;
  return (
    <div>
      {/* A long table scrolls inside a box of its own, so only the rows on screen are drawn: thousands of rows stay quick. */}
      <div className={tall ? "flex h-[min(75vh,48rem)] flex-col" : undefined}>
      <DataTable
        table={table}
        fill={tall}
        resizeColumns
        reorderColumns
        loading={props.loading && rows.length === 0}
        loadingRows={4}
        empty={{ title: props.all.length ? "No rows match" : "Nothing here yet", description: props.all.length ? "Change the filters or the search to see more." : "Add a page with New, a bookmark from its menu, or a source in the settings." }}
        onRowClick={(row) => props.open(row.original)}
        onCellEdit={({ row, columnId, value }) => {
          const c = columns.find((x) => x.id === columnId);
          // The day picked, as the calendar here reads it (not the UTC day of its midnight).
          const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
          if (c) setValue(row.original, c, value instanceof Date ? day(value) : value);
        }}
      />
      </div>
      <button
        type="button"
        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-muted-foreground text-sm hover:bg-accent hover:text-foreground"
        onClick={() => props.newPage(props.groupValue && groupStart(props.groupValue.column, props.groupValue.key))}
      >
        <PlusIcon className="size-4" />
        New page
      </button>
    </div>
  );
}
