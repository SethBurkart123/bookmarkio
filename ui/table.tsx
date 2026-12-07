import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { VisibilityState } from "@tanstack/react-table";
import type { RenderedBookmark } from "../src/contracts.ts";
import { Icon, type TimelineProps } from "./feed.tsx";
import { TagPill } from "./tags.tsx";
import { DataTable, DataTableViewOptions, ROW_HEIGHT, useDataTable, type ColumnDef } from "@/components/fluid/data-table";
import { cn } from "@/lib/utils";

const NEAR_END = 1200; // px from the bottom at which the next page loads
const STEPS: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
// Dropped in this order as the table narrows (it narrows when the reading pane opens).
const DROPS: [column: string, below: number][] = [
  ["tags", 900],
  ["collections", 760],
  ["author", 560],
];
const typing = (el: Element) => el.closest("input, textarea, select, [contenteditable]");
const thisYear = new Date().getFullYear();
const short = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const saved = (iso: string) => (new Date(iso).getFullYear() === thisYear ? short : long).format(new Date(iso));

/** The library as rows, a sibling of the feed's Timeline: the same loaded items, selection and paging. */
export function BookmarkTable({ t, edits, selected, marks, platform, onSelect, onClick, onTag, children }: TimelineProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  const [hidden, setHidden] = useState<VisibilityState>({});
  const data = useMemo(() => t.items.map((b) => (edits[b.id] ? { ...b, ...edits[b.id] } : b)), [t.items, edits]);
  // Cells read these through a ref, so the columns stay the same objects and the table keeps its layout across renders.
  const live = useRef({ platform, marks, onTag });
  live.current = { platform, marks, onTag };

  const columns = useMemo<ColumnDef<RenderedBookmark>[]>(
    () => [
      {
        id: "platform",
        header: "",
        size: 40,
        enableResizing: false,
        enableHiding: false,
        cell: ({ row }) => live.current.platform && <Icon plugin={live.current.platform(row.original.plugin)} />,
      },
      {
        id: "title",
        header: "Title",
        accessorFn: (b) => b.title ?? b.text.trimStart().split("\n")[0],
        enableHiding: false,
        meta: { className: "w-full" },
        cell: ({ getValue }) => <span className="block truncate text-foreground">{getValue() as string}</span>,
      },
      { id: "author", header: "Author", accessorFn: (b) => b.author ?? "", size: 160, cell: ({ getValue }) => <span className="block truncate">{getValue() as string}</span> },
      {
        id: "collections",
        header: "Collections",
        accessorFn: (b) => b.collections.join(", "),
        size: 160,
        cell: ({ getValue }) => <span className="block truncate">{getValue() as string}</span>,
      },
      {
        id: "tags",
        header: "Tags",
        accessorFn: (b) => b.tags.join(", "),
        size: 200,
        cell: ({ row }) => (
          <span className="flex gap-1 overflow-hidden">
            {row.original.tags.map((tag) => (
              <TagPill key={tag} name={tag} style={live.current.marks[tag]} onClick={() => live.current.onTag(tag)} />
            ))}
          </span>
        ),
      },
      {
        id: "saved",
        header: "Saved",
        accessorFn: (b) => b.savedAt,
        size: 112,
        meta: { className: "text-right tabular-nums" },
        cell: ({ getValue }) => saved(getValue() as string),
      },
      {
        id: "options",
        header: ({ table }) => <DataTableViewOptions table={table} size="compact" />,
        size: 44,
        enableResizing: false,
        enableHiding: false,
        meta: { className: "py-0" },
      },
    ],
    [],
  );

  const auto = Object.fromEntries(DROPS.filter(([, below]) => width < below).map(([id]) => [id, false]));
  const table = useDataTable({
    data,
    columns,
    getRowId: (b) => b.id,
    // The server pages newest first and has no sort or column filters, so sorting or filtering the part loaded would lie.
    manualPagination: true,
    enableSorting: false,
    enableColumnFilters: false,
    enableColumnPinning: false,
    enableMultiRowSelection: false,
    state: { rowSelection: selected ? { [selected]: true } : {}, columnVisibility: { ...auto, ...hidden, platform: !!platform } },
    onColumnVisibilityChange: (next) => setHidden((old) => (typeof next === "function" ? next(old) : next)),
  });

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
    if (!step || e.metaKey || e.ctrlKey || e.altKey || typing(el)) return;
    if (e.key.startsWith("Arrow") && el !== document.body && !box.current!.contains(el)) return; // arrows scroll the reading pane when focus is there
    e.preventDefault();
    const j = Math.min(Math.max(data.findIndex((b) => b.id === selected) + step, 0), data.length - 1);
    const v = viewport();
    if (j < 0 || !v) return;
    // Rows sit under the sticky header, so they have the box less its height.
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
        "flex h-full min-w-0 flex-col [&_[data-slot=selection-fill]]:rounded-none! [&_[data-slot=selection-fill]]:bg-brand/8",
        // The feed's selection mark: a tint, and an accent bar on the leading edge.
        "[&_tr[data-state=selected]>td:first-child]:shadow-[inset_2px_0_var(--brand)]",
        // Narrows to the feed's column when the reading pane opens beside it (the pane only opens at this width).
        selected && "min-[1100px]:w-(--col) min-[1100px]:border-e",
      )}
    >
      {body}
    </div>
  );
}
