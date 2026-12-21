import { ChevronRightIcon, CircleCheckIcon, FileTextIcon, FolderIcon, FolderPlusIcon, PlusIcon, Table2Icon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type MouseEvent, type ReactNode } from "react";
import type { PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { DeleteConfirm, SelectionBar } from "../bulk.tsx";
import { useAction, useBinding, useCaps } from "../shortcuts.ts";
import type { View } from "../topbar.tsx";
import { createPage, movePages, openPage, pageTitle, usePages } from "./pages.ts";
import { Button } from "@/components/fluid/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/fluid/context-menu";
import { MenuItem } from "@/components/fluid/menu-item";
import { DataTable, selectColumn, useDataTable, type ColumnDef } from "@/components/fluid/data-table";
import { cn } from "@/lib/utils";

const thisYear = new Date().getFullYear();
const short = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const date = (iso: string) => (new Date(iso).getFullYear() === thisYear ? short : long).format(new Date(iso));
// Folders first, then as the tree orders siblings.
const order = (a: PageSummary, b: PageSummary) =>
  Number(a.kind !== "folder") - Number(b.kind !== "folder") || a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
// The library's row marks: the sidebar's selected surface at half on hover, a ring on keyboard focus.
const MARK = "cursor-pointer text-start outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring data-picked:bg-sidebar-accent data-drop:ring-2 data-drop:ring-primary data-drop:ring-inset";
/** A row, tile or table row of the list, by the element in it. */
const idOf = (el: EventTarget | null) => {
  const row = (el as Element | null)?.closest?.<HTMLElement>("[data-page], tr[data-row-id]");
  return row?.dataset.page ?? row?.dataset.rowId;
};

function PageIcon({ p, className }: { p: PageSummary; className?: string }) {
  if (p.icon) return <span className={cn("shrink-0 leading-none", className)}>{p.icon}</span>;
  const Glyph = p.kind === "folder" ? FolderIcon : p.kind === "database" ? Table2Icon : FileTextIcon;
  return <Glyph className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

/** A folder's contents (the root's without one) in the library's three views. */
export function Browse({ folder, view }: { folder?: string; view: View }) {
  const pages = usePages();
  const byId = useMemo(() => new Map(pages?.map((p) => [p.id, p])), [pages]);
  // Every parent's children in order; the root's under undefined.
  const kids = useMemo(() => {
    const m = new Map<string | undefined, PageSummary[]>();
    for (const p of [...(pages ?? [])].sort(order)) m.set(p.parentId, [...(m.get(p.parentId) ?? []), p]);
    return m;
  }, [pages]);
  const items = kids.get(folder) ?? [];
  const chain: PageSummary[] = [];
  for (let p = byId.get(folder!); p; p = byId.get(p.parentId!)) chain.unshift(p);
  const path = chain.map(pageTitle).join(" / ");

  // Several can be picked (⌘-click, shift-click, the boxes, the select key) to delete or drag into a folder together.
  const [picked, setPicked] = useState<string[]>([]);
  const [aimed, setAimed] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string[]>();
  const anchor = useRef<string>(undefined);
  const dragged = useRef<string[]>([]);
  const over = useRef<HTMLElement>(undefined);
  const [selectCaps, deleteCaps] = [useCaps("select"), useCaps("delete")];
  useEffect(() => setPicked([]), [folder, view]);
  const toggle = (id: string) => ((anchor.current = id), setPicked((ps) => (ps.includes(id) ? ps.filter((x) => x !== id) : [...ps, id])));
  const click = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, id: string) => {
    if (e.metaKey || e.ctrlKey) return toggle(id);
    const ids = items.map((p) => p.id);
    const [a, b] = [ids.indexOf(anchor.current!), ids.indexOf(id)].sort((x, y) => x - y);
    if (e.shiftKey && a! >= 0) return setPicked(ids.slice(a, b! + 1));
    anchor.current = id;
    setPicked([]);
    openPage(id);
  };
  useAction("delete", picked.length ? () => setDeleting(picked) : undefined);
  // A table row's own key is the table's.
  useAction("select", () => {
    const at = document.activeElement;
    const id = idOf(at);
    if (id && !at?.closest("tr")) toggle(id);
  });
  // A folder takes its contents with it, so a picked page inside one may already be gone: its 404 is fine.
  const remove = (ids: string[]) => {
    setPicked([]);
    void Promise.allSettled(ids.map((id) => api("DELETE /api/pages/:id", { id })));
  };
  // A page can't go under itself or anything below it.
  const under = (id: string, of: string[]) => {
    for (let p = byId.get(id); p; p = byId.get(p.parentId!)) if (of.includes(p.id)) return true;
    return false;
  };
  const clearOver = () => (over.current?.removeAttribute("data-drop"), (over.current = undefined));
  const drag = {
    // A table row only drags from its cells, not from its box, which drags a run of rows to select them.
    onMouseDownCapture: (e: MouseEvent) => {
      const row = (e.target as Element).closest<HTMLElement>("tr[data-row-id]");
      if (row && !(e.target as Element).closest("[role=checkbox], [data-select-hit]")) row.draggable = true;
    },
    onDragStart: (e: DragEvent) => {
      const id = idOf(e.target);
      if (!id) return;
      dragged.current = picked.includes(id) ? picked : [id];
      e.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (e: DragEvent) => {
      const id = idOf(e.target);
      const el = (e.target as Element).closest<HTMLElement>("[data-page], tr[data-row-id]");
      if (!id || !el || !dragged.current.length || under(id, dragged.current)) return clearOver();
      e.preventDefault();
      if (over.current === el) return;
      clearOver();
      el.setAttribute("data-drop", "");
      over.current = el;
    },
    onDragLeave: (e: DragEvent) => e.currentTarget.contains(e.relatedTarget as Node) || clearOver(),
    onDrop: (e: DragEvent) => {
      const id = idOf(e.target);
      const ids = dragged.current;
      clearOver();
      dragged.current = [];
      if (!id || ids.length === 0 || under(id, ids)) return;
      e.preventDefault();
      movePages(ids.map((d) => ({ id: d, parentId: id })));
      setPicked([]);
    },
    onDragEnd: (e: DragEvent) => {
      clearOver();
      dragged.current = [];
      (e.target as HTMLElement).draggable = (e.target as HTMLElement).tagName !== "TR";
    },
  };
  const aim = (e: { target: EventTarget }) => {
    const id = idOf(e.target);
    if (id) setAimed(picked.includes(id) ? picked : [id]);
  };
  const one = aimed.length === 1 && aimed[0]!;

  const List = { feed: Rows, table: Table, grid: Tiles }[view];
  let body: ReactNode = null;
  if (items.length > 0) body = <List items={items} kids={kids} path={path} picked={picked} onPicked={setPicked} onClick={click} />;
  else if (pages)
    body = (
      <Empty className="gap-4 md:py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon" className="mb-4">
            <FolderIcon />
          </EmptyMedia>
          <EmptyDescription>Nothing here yet</EmptyDescription>
        </EmptyHeader>
        <Button size="compact" leadingIcon={PlusIcon} onClick={() => createPage(folder)}>
          New page
        </Button>
      </Empty>
    );

  return (
    <div className="relative h-full min-w-0">
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <div className="h-full min-w-0 overflow-y-auto overscroll-contain" {...drag}>
              {body}
            </div>
          }
          filter={(t) => !!idOf(t)}
          onContextMenu={aim}
        />
        <ContextMenuContent className="w-56">
          {one && <MenuItem index={0} icon={CircleCheckIcon} label={picked.includes(one) ? "Deselect" : "Select"} shortcut={selectCaps} onSelect={() => toggle(one)} />}
          <MenuItem index={one ? 1 : 0} icon={Trash2Icon} label="Delete" destructive shortcut={aimed.every((id) => picked.includes(id)) ? deleteCaps : undefined} onSelect={() => setDeleting(aimed)} />
        </ContextMenuContent>
      </ContextMenu>
      <SelectionBar noun="note" count={picked.length} onClear={() => setPicked([])}>
        <Button variant="ghost" size="compact" leadingIcon={Trash2Icon} className="rounded-full hover:text-destructive-foreground" shortcut={deleteCaps} onClick={() => setDeleting(picked)}>
          Delete
        </Button>
      </SelectionBar>
      <DeleteConfirm
        question={deleting && `Delete ${deleting.length === 1 ? "this note" : `${deleting.length} notes`}?`}
        description="Anything inside a folder goes with it."
        onClose={() => setDeleting(undefined)}
        onConfirm={() => remove(deleting!)}
      />
    </div>
  );
}

/** A folder's New page and New folder, for the top bar. */
export function Create({ folder }: { folder?: string }) {
  return (
    <>
      <Button variant="ghost" size="compact" leadingIcon={PlusIcon} onClick={() => createPage(folder)}>
        New page
      </Button>
      <Button variant="ghost" size="compact" leadingIcon={FolderPlusIcon} onClick={() => createPage(folder, "folder")}>
        New folder
      </Button>
    </>
  );
}

/** Notes, then the page's or folder's ancestors and itself; a long chain keeps its first and last two, with an ellipsis between. */
export function Breadcrumb({ pages, id }: { pages: PageSummary[]; id: string }) {
  const chain: PageSummary[] = [];
  for (let p = pages.find((x) => x.id === id); p; p = pages.find((x) => x.id === p!.parentId)) chain.unshift(p);
  const shown = [undefined, ...(chain.length > 3 ? [chain[0]!, null, ...chain.slice(-2)] : chain)];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-0.5 text-sm">
      {shown.map((p, i) => {
        const current = (p?.id ?? "notes") === id;
        return (
          <span key={p === null ? "…" : (p?.id ?? "notes")} className="flex min-w-0 items-center gap-0.5">
            {i > 0 && <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/64" />}
            {p === null ? (
              <span className="px-1.5 text-muted-foreground">…</span>
            ) : (
              <button
                type="button"
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  current ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => openPage(p?.id ?? "notes")}
              >
                {p && <PageIcon p={p} />}
                <span className="max-w-48 truncate">{p ? pageTitle(p) : "Notes"}</span>
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

type ListProps = {
  items: PageSummary[];
  kids: Map<string | undefined, PageSummary[]>;
  path: string;
  picked: string[];
  onPicked(ids: string[]): void;
  /** A row's click: ⌘ toggles, shift extends, otherwise it opens. */
  onClick(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, id: string): void;
};

/** The title, and after a folder's its count of direct children under a folder glyph: the folder cue in every view. */
function Title({ p, count, className }: { p: PageSummary; count?: number; className?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className={cn("truncate", className)}>{pageTitle(p)}</span>
      {p.kind === "folder" && (
        <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 text-muted-foreground text-xs leading-5 tabular-nums">
          <FolderIcon className="size-3" />
          {count ?? 0}
        </span>
      )}
    </span>
  );
}

const Updated = ({ p }: { p: PageSummary }) => p.kind !== "folder" && <span className="ms-auto shrink-0 text-muted-foreground text-xs tabular-nums">{date(p.updatedAt)}</span>;

// shortcut: duplicates SIZES and the store in ui/grid.tsx, read through its localStorage key and event; fold when grid.tsx exports useSize.
const TILES = [180, 240, 320, 420];
const onTile = (changed: () => void) => {
  addEventListener("bookmarkest:tile", changed);
  return () => removeEventListener("bookmarkest:tile", changed);
};
const tileWidth = () => {
  try {
    return TILES[Number(localStorage.getItem("bookmarkest.tile") ?? 1)] ?? 240;
  } catch {
    return 240;
  }
};

function Tiles({ items, kids, picked, onClick }: ListProps) {
  const width = useSyncExternalStore(onTile, tileWidth);
  return (
    <div className="grid gap-2 p-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${width}px, 1fr))` }}>
      {items.map((p) => (
        <button key={p.id} type="button" draggable data-page={p.id} data-picked={picked.includes(p.id) || undefined} className={cn(MARK, "flex min-w-0 flex-col gap-2 rounded-xl p-2")} onClick={(e) => onClick(e, p.id)}>
          {/* Where a bookmark tile has its picture: the page's start, or what the folder holds. */}
          <div className="flex aspect-video w-full flex-col gap-2 overflow-hidden rounded-lg bg-muted/50 p-3 outline outline-border -outline-offset-1">
            <PageIcon p={p} className={p.icon ? "text-2xl" : "size-6"} />
            {p.kind === "folder" ? (
              // Fills the box, so the fade marks only a list cut by its bottom edge.
              <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden text-muted-foreground text-xs leading-5 [mask-image:linear-gradient(#000_calc(100%-1rem),transparent)]">
                {kids.get(p.id)?.slice(0, 5).map((c) => (
                  <li key={c.id} className="flex min-w-0 items-center gap-1.5">
                    <PageIcon p={c} className={c.icon ? "w-3.5 text-center text-xs" : "size-3.5"} />
                    <span className="truncate">{pageTitle(c)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              p.excerpt && <p className="line-clamp-3 text-muted-foreground text-xs leading-5">{p.excerpt}</p>
            )}
          </div>
          <div className="flex h-5 min-w-0 items-center gap-2">
            <Title p={p} count={kids.get(p.id)?.length} className="font-medium text-sm" />
            <Updated p={p} />
          </div>
        </button>
      ))}
    </div>
  );
}

function Rows({ items, kids, picked, onClick }: ListProps) {
  return (
    <div className="mx-auto min-h-full max-w-170 min-[800px]:border-x">
      {items.map((p) => {
        const excerpt = p.kind === "folder" ? kids.get(p.id)?.map(pageTitle).join(", ") : p.excerpt;
        return (
          <button key={p.id} type="button" draggable data-page={p.id} data-picked={picked.includes(p.id) || undefined} className={cn(MARK, "flex w-full items-center gap-3 border-b p-4 focus-visible:ring-inset")} onClick={(e) => onClick(e, p.id)}>
            <PageIcon p={p} className={p.icon ? "w-5 text-center text-lg" : "size-5"} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <Title p={p} count={kids.get(p.id)?.length} className="font-medium text-sm" />
              {excerpt && <span className="truncate text-muted-foreground text-sm">{excerpt}</span>}
            </span>
            <Updated p={p} />
          </button>
        );
      })}
    </div>
  );
}

const columns = (selectKey: string): ColumnDef<PageSummary & { path: string; count?: number }>[] => [
  selectColumn(selectKey),
  { id: "icon", header: "", size: 40, enableResizing: false, cell: ({ row }) => <PageIcon p={row.original} /> },
  {
    id: "title",
    header: "Title",
    accessorFn: pageTitle,
    meta: { className: "w-full" },
    cell: ({ row }) => <Title p={row.original} count={row.original.count} className="text-foreground" />,
  },
  { id: "folder", header: "Folder", accessorKey: "path", size: 200, cell: ({ getValue }) => <span className="block truncate">{getValue() as string}</span> },
  { id: "updated", header: "Updated", accessorFn: (p) => p.updatedAt, size: 112, meta: { className: "text-right tabular-nums" }, cell: ({ getValue }) => date(getValue() as string) },
];

function Table({ items, kids, path, picked, onPicked }: ListProps) {
  const data = useMemo(() => items.map((p) => ({ ...p, path, count: kids.get(p.id)?.length })), [items, kids, path]);
  const selectKey = useBinding("select");
  // The boxes, keys and select-all say which rows are picked; the list above holds them.
  const rowSelection = useMemo(() => Object.fromEntries(picked.map((id) => [id, true])), [picked]);
  const now = useRef(rowSelection);
  now.current = rowSelection;
  // manualPagination: every row on one page, as the library's table (which pages through the server instead).
  const table = useDataTable({
    data,
    columns: useMemo(() => columns(selectKey), [selectKey]),
    getRowId: (p) => p.id,
    manualPagination: true,
    enableSorting: false,
    enableColumnFilters: false,
    enableColumnPinning: false,
    enableHiding: false,
    state: { rowSelection },
    onRowSelectionChange: (next) => {
      now.current = typeof next === "function" ? next(now.current) : next;
      onPicked(Object.keys(now.current).filter((id) => now.current[id]));
    },
  });
  return (
    // The library table's row marks: square, on the sidebar's surfaces.
    <div className="flex h-full min-w-0 flex-col [&_.ff-fade-l]:hidden [&_.ff-fade-r]:hidden [&_.table-row-highlight]:max-w-full [&_.table-row-highlight]:rounded-none! [&_.table-row-highlight]:bg-sidebar-accent/50 [&_tr[data-drop]_td]:bg-primary/15">
      <DataTable table={table} selectKey={selectKey} fill resizeColumns onRowClick={(row) => openPage(row.id)} />
    </div>
  );
}
