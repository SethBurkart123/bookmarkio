import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LockIcon,
  NotebookTextIcon,
  PencilIcon,
  PlusIcon,
  Share2Icon,
  Trash2Icon,
  WaypointsIcon,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import type { PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { ConfirmPopup } from "../controls.tsx";
import { ShareDialog, type ShareRequest } from "../share.tsx";
import { createPage, openPage, pageTitle, usePages } from "./pages.ts";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownEmpty, DropdownMenu, DropdownSearch, DropdownSub, DropdownSubContent, DropdownSubTrigger, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Tooltip } from "@/components/fluid/tooltip";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuActions, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/fluid/sidebar";
import { cn } from "@/lib/utils";

const OPEN = "bookmarkest.open-pages"; // also holds NOTES when the whole section is folded
const NOTES = "#notes";
const INDENT = 24; // px per level, the step of a platform's collections, up to MAX_DEPTH levels so deep rows keep room for their title
const MAX_DEPTH = 5;
/** A drop target, drawn like the insertion line so it never reads as the selection. */
const DROP_INTO = "ring-2 ring-inset ring-primary";

type Row ={ p: PageSummary; depth: number };
/** Where a dragged row lands: before, into or after the row `id`; no id is the top level. */
type Drop = { id?: string; where: "before" | "inside" | "after" };

const read = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(OPEN) ?? "[]");
  } catch {
    return [];
  }
};

/** The row `id` and every row under it, as the [start, end) of their run in the depth-first `tree`. */
function subtree(tree: Row[], id: string) {
  const start = tree.findIndex((r) => r.p.id === id);
  let end = start + 1;
  while (end < tree.length && tree[end]!.depth > tree[start]!.depth) end++;
  return [start, end] as const;
}

/** The sidebar's "Notes" section: the graph, then every page and folder as a tree, folded per row. */
export function NotesTree({ selected }: { selected?: string }) {
  const pages = usePages() ?? [];
  const { setOpenMobile } = useSidebar();
  const [opened, setOpened] = useState(read);
  const [deleting, setDeleting] = useState<PageSummary>();
  const [sharing, setSharing] = useState<ShareRequest>();
  const [renaming, setRenaming] = useState<string>();
  const fresh = useRef(new Set<string>()); // folders still on their first name: left empty, they are deleted
  const [dragging, setDragging] = useState<string>();
  const [drop, setDrop] = useState<Drop>();

  const save = (change: (opened: string[]) => string[]) =>
    setOpened((opened) => {
      const next = change(opened);
      try {
        localStorage.setItem(OPEN, JSON.stringify(next));
      } catch {}
      return next;
    });
  const toggle = (id: string) => save((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  /** Unfolds the section, and the row `id` in it. */
  const expand = (id?: string) => save((o) => [...o.filter((x) => x !== NOTES && x !== id), ...(id ? [id] : [])]);

  // A new folder (created here or from the Add menu) is named in its row.
  useEffect(() => {
    const onRename = (e: Event) => {
      fresh.current.add((e as CustomEvent<string>).detail);
      setRenaming((e as CustomEvent<string>).detail);
      expand();
    };
    addEventListener("bookmarkest:rename-page", onRename);
    return () => removeEventListener("bookmarkest:rename-page", onRename);
  }, []);

  const children = new Map<string | undefined, PageSummary[]>();
  const order = (a: PageSummary, b: PageSummary) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  for (const p of [...pages].sort(order)) children.set(p.parentId, [...(children.get(p.parentId) ?? []), p]);
  // Depth-first with an explicit stack: page trees can be deeper than the JS call stack.
  const tree: Row[] = [];
  const stack: Row[] = (children.get(undefined) ?? []).map((p) => ({ p, depth: 0 })).reverse();
  for (let row = stack.pop(); row; row = stack.pop()) {
    const depth = row.depth + 1;
    tree.push(row);
    stack.push(...(children.get(row.p.id) ?? []).map((p) => ({ p, depth })).reverse());
  }
  // Private by its own flag or a parent's (parents come first in the tree): hidden from AI connections.
  const secret = new Set<string>();
  for (const { p } of tree) if (p.private || (p.parentId && secret.has(p.parentId))) secret.add(p.id);
  // The branch holding the selected page always shows it.
  const forced = new Set<string>();
  for (let p = pages.find((x) => x.id === selected); p?.parentId; p = pages.find((x) => x.id === p!.parentId)) forced.add(p.parentId);
  const isOpen = (id: string) => children.has(id) && (opened.includes(id) || forced.has(id));
  const sectionOpen = !opened.includes(NOTES);
  const rows: Row[] = [];
  let hidden = Infinity; // rows deeper than this sit in a folded row
  for (const row of tree) {
    if (row.depth > hidden) continue;
    hidden = isOpen(row.p.id) ? Infinity : row.depth;
    rows.push(row);
  }
  // A row cannot be dropped into itself or anything under it.
  const locked = new Set(dragging ? tree.slice(...subtree(tree, dragging)).map((r) => r.p.id) : []);

  const go = (id: string) => {
    openPage(id);
    setOpenMobile(false);
  };
  const add = (parentId?: string, kind?: "folder") => {
    if (parentId) expand(parentId);
    if (!kind) setOpenMobile(false);
    createPage(parentId, kind);
  };
  // The server refuses a move under the page's own subtree; the tree then simply stays as it was.
  const move = (id: string, parentId?: string, position?: number) => {
    if (parentId) expand(parentId);
    api("PATCH /api/pages/:id", { id, body: { parentId: parentId ?? null, position } }).catch(() => {});
  };
  const rename = (p: PageSummary, title: string) => {
    setRenaming(undefined);
    if (fresh.current.delete(p.id) && !title) return void remove(p);
    if (title !== p.title) api("PATCH /api/pages/:id", { id: p.id, body: { title } });
  };
  const remove = async (p: PageSummary) => {
    const { ids } = await api("DELETE /api/pages/:id", { id: p.id });
    if (selected && ids.includes(selected)) go(p.parentId ?? "notes");
  };

  const dragOver = (e: DragEvent, target: Drop) => {
    if (!dragging || (target.id && locked.has(target.id))) return;
    e.preventDefault();
    if (drop?.id !== target.id || drop?.where !== target.where) setDrop(target);
  };
  const dragEnd = () => {
    setDragging(undefined);
    setDrop(undefined);
  };
  const place = (e: DragEvent, target: Drop) => {
    e.preventDefault();
    dragEnd();
    if (!dragging) return;
    const others = (parentId?: string) => (children.get(parentId) ?? []).filter((p) => p.id !== dragging);
    const last = (parentId?: string) => Math.max(0, ...others(parentId).map((p) => p.position)) + 1;
    let { id, where } = target;
    // Just below an unfolded row is above its first child.
    if (id && where === "after" && isOpen(id)) {
      const first = others(id)[0];
      [id, where] = first ? [first.id, "before"] : [id, "inside"];
    }
    if (where === "inside") return move(dragging, id, last(id));
    const at = pages.find((p) => p.id === id)!;
    const siblings = others(at.parentId);
    const i = siblings.indexOf(at);
    const [a, b] = where === "before" ? [siblings[i - 1], at] : [at, siblings[i + 1]];
    move(dragging, at.parentId, a && b ? (a.position + b.position) / 2 : a ? a.position + 1 : b!.position - 1);
  };

  const items = rows.map(({ p, depth }) => {
    const kids = children.has(p.id);
    const open = isOpen(p.id);
    const inset = Math.min(depth, MAX_DEPTH) * INDENT;
    const Icon = p.kind ? (open ? FolderOpenIcon : FolderIcon) : FileTextIcon;
    const icon = p.icon ? <span className="text-sm leading-none">{p.icon}</span> : <Icon className="size-4" />;
    const here = drop?.id === p.id ? drop.where : undefined;
    return (
      <SidebarMenuItem
        key={p.id}
        style={{ paddingInlineStart: inset }}
        onDragOver={(e) => {
          const { top, height } = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - top) / height;
          dragOver(e, { id: p.id, where: y < 0.25 ? "before" : y > 0.75 ? "after" : "inside" });
        }}
        onDrop={(e) => place(e, { id: p.id, where: here ?? "inside" })}
      >
        {/* The guides of a platform's collections, one per level. */}
        {Array.from({ length: Math.min(depth, MAX_DEPTH) }, (_, level) => (
          <span key={level} aria-hidden className="absolute inset-y-0 border-sidebar-border border-l" style={{ left: 15 + level * INDENT }} />
        ))}
        {here && here !== "inside" && (
          <span aria-hidden className={cn("pointer-events-none absolute right-0 z-10 h-0.5 rounded-full bg-primary", here === "before" ? "-top-px" : "-bottom-px")} style={{ left: inset }} />
        )}
        {renaming === p.id ? (
          <div className="flex h-8 items-center gap-2 rounded-lg px-2 font-medium text-sm ring-2 ring-sidebar-ring">
            <span className="grid size-4 shrink-0 place-items-center text-muted-foreground">{icon}</span>
            <input
              autoFocus
              aria-label="Folder name"
              placeholder="Untitled"
              defaultValue={p.title}
              className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground"
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => rename(p, e.currentTarget.value.trim())}
              onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.value = p.title;
                if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
              }}
            />
          </div>
        ) : (
          <SidebarMenuButton
            className={cn("group/row", here === "inside" && DROP_INTO, dragging === p.id && "opacity-50")}
            isActive={p.id === selected}
            aria-current={p.id === selected ? "page" : undefined}
            aria-expanded={kids ? open : undefined}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("application/x-bookmarkest-page", p.id);
              setDragging(p.id);
            }}
            onDragEnd={dragEnd}
            onClick={() => {
              go(p.id);
              if (p.kind) expand(p.id);
            }}
            // One Tab stop per row: the arrows open and close it, the chevron is for the pointer.
            onKeyDown={(e) => kids && e.key === (open ? "ArrowLeft" : "ArrowRight") && toggle(p.id)}
          >
            {/* With children, the chevron takes the icon's place while the row is hovered. */}
            <span className={cn("grid size-4 shrink-0 place-items-center text-muted-foreground", kids && "group-hover/row:invisible pointer-coarse:invisible")}>{icon}</span>
            <span className="min-w-0 flex-1 truncate">{pageTitle(p)}</span>
            {secret.has(p.id) && <LockIcon role="img" aria-label="Private" className={cn("size-3.5! shrink-0 text-muted-foreground", !p.private && "opacity-48")} />}
          </SidebarMenuButton>
        )}
        {kids && renaming !== p.id && (
          <SidebarMenuAction
            className="right-auto top-1 opacity-0 hover:opacity-100 focus-visible:opacity-100 peer-hover/menu-button:opacity-100 pointer-coarse:opacity-100"
            style={{ left: 6 + inset }}
            tabIndex={-1}
            aria-hidden
            onClick={() => toggle(p.id)}
          >
            <ChevronRightIcon className={cn(open && "rotate-90")} />
          </SidebarMenuAction>
        )}
        <SidebarMenuActions showOnHover>
          <DropdownMenu>
            <SidebarMenuAction render={<DropdownTrigger />} aria-label={`More for ${pageTitle(p)}`} title="More">
              <EllipsisIcon />
            </SidebarMenuAction>
            <DropdownContent align="start" className="w-52">
              <MenuItem index={0} icon={FilePlusIcon} label="New page inside" onSelect={() => add(p.id)} />
              {p.kind && <MenuItem index={1} icon={FolderPlusIcon} label="New folder inside" onSelect={() => add(p.id, "folder")} />}
              {p.kind && <MenuItem index={2} icon={PencilIcon} label="Rename" onSelect={() => setRenaming(p.id)} />}
              <DropdownSub>
                <DropdownSubTrigger index={p.kind ? 3 : 1} icon={FolderInputIcon} label="Move to…" />
                <DropdownSubContent className="w-60">
                  <MoveTo page={p} tree={tree} onMove={(parentId) => move(p.id, parentId)} />
                </DropdownSubContent>
              </DropdownSub>
              <Tooltip content="Hidden, with its subpages, from scoped AI connections. Still syncs across your devices." side="right">
                <MenuItem
                  index={p.kind ? 4 : 2}
                  icon={LockIcon}
                  label="Private"
                  checked={secret.has(p.id)}
                  disabled={secret.has(p.id) && !p.private}
                  onSelect={() => api("PATCH /api/pages/:id", { id: p.id, body: { private: !p.private } })}
                />
              </Tooltip>
              {secret.has(p.id) ? (
                // A disabled item takes no pointer events, so the span carries the tooltip.
                <Tooltip content="Private pages, and pages in a private folder, can't be shared." side="right">
                  <span className="block">
                    <MenuItem index={p.kind ? 5 : 3} icon={Share2Icon} label="Share…" disabled />
                  </span>
                </Tooltip>
              ) : (
                <MenuItem index={p.kind ? 5 : 3} icon={Share2Icon} label="Share…" onSelect={() => setSharing({ target: { kind: "page", targetId: p.id }, name: pageTitle(p) })} />
              )}
              <MenuItem index={p.kind ? 6 : 4} icon={Trash2Icon} label="Delete" destructive onSelect={() => setDeleting(p)} />
            </DropdownContent>
          </DropdownMenu>
          <SidebarMenuAction aria-label={`New page in ${pageTitle(p)}`} title="New page inside" onClick={() => add(p.id)}>
            <PlusIcon />
          </SidebarMenuAction>
        </SidebarMenuActions>
      </SidebarMenuItem>
    );
  });

  const [start, end] = deleting ? subtree(tree, deleting.id) : [0, 1];
  const n = end - start - 1;
  return (
    <SidebarGroup>
      <div
        className={cn("flex items-center rounded-lg", selected === "notes" && "bg-sidebar-accent", drop && !drop.id && DROP_INTO)}
        onDragOver={(e) => dragOver(e, { where: "inside" })}
        onDrop={(e) => place(e, { where: "inside" })}
      >
        <SidebarGroupLabel
          render={<button type="button" aria-current={selected === "notes" ? "page" : undefined} onClick={() => go("notes")} />}
          data-active={selected === "notes"}
          className="text-muted-foreground hover:text-foreground data-[active=true]:text-foreground"
        >
          Notes
        </SidebarGroupLabel>
        <button
          type="button"
          className="-ms-1.5 grid size-5 place-items-center rounded-md text-muted-foreground outline-hidden ring-sidebar-ring hover:text-foreground focus-visible:ring-2"
          aria-label={sectionOpen ? "Fold notes" : "Unfold notes"}
          aria-expanded={sectionOpen}
          onClick={() => toggle(NOTES)}
        >
          <ChevronDownIcon className={cn("size-3", !sectionOpen && "-rotate-90")} />
        </button>
        <DropdownMenu>
          <DropdownTrigger
            render={<Button variant="ghost" size="icon-xs" className="ms-auto me-1 text-muted-foreground hover:text-foreground" aria-label="New" title="New" />}
          >
            <PlusIcon />
          </DropdownTrigger>
          <DropdownContent align="end" className="w-44">
            <MenuItem index={0} icon={FilePlusIcon} label="New page" onSelect={() => add()} />
            <MenuItem index={1} icon={FolderPlusIcon} label="New folder" onSelect={() => add(undefined, "folder")} />
          </DropdownContent>
        </DropdownMenu>
      </div>
      {sectionOpen && (
        <SidebarMenu className="gap-0">
          <SidebarMenuItem>
            <SidebarMenuButton isActive={selected === "graph"} aria-current={selected === "graph" ? "page" : undefined} onClick={() => go("graph")}>
              <WaypointsIcon className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Graph</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {items}
        </SidebarMenu>
      )}
      <ShareDialog request={sharing} onClose={() => setSharing(undefined)} />
      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(undefined)}>
        <ConfirmPopup
          question={`Delete “${deleting ? pageTitle(deleting) : ""}”?`}
          description={n > 0 && !deleting?.kind ? (n === 1 ? "Its sub-page goes with it." : `Its ${n} sub-pages go with it.`) : undefined}
        >
          <Button variant="destructive" onClick={() => (remove(deleting!), setDeleting(undefined))}>
            {!deleting?.kind ? "Delete page" : n ? `Delete folder and ${n === 1 ? "1 item" : `${n} items`}` : "Delete folder"}
          </Button>
        </ConfirmPopup>
      </AlertDialog>
    </SidebarGroup>
  );
}

/** "Move to…": the top level, then every folder and page the row can move under (not itself, not its own subtree, not where it is). */
function MoveTo({ page, tree, onMove }: { page: PageSummary; tree: Row[]; onMove(parentId?: string): void }) {
  const [query, setQuery] = useState("");
  const [start, end] = subtree(tree, page.id);
  const q = query.trim().toLowerCase();
  const targets = [...tree.slice(0, start), ...tree.slice(end)].map((r) => r.p).filter((p) => p.id !== page.parentId && pageTitle(p).toLowerCase().includes(q));
  const root = page.parentId && "notes".includes(q);
  return (
    <>
      <DropdownSearch value={query} onValueChange={setQuery} placeholder="Move to…" />
      {root && <MenuItem index={0} icon={NotebookTextIcon} label="Notes" onSelect={() => onMove()} />}
      {targets.map((p, i) => (
        <MenuItem key={p.id} index={i + (root ? 1 : 0)} icon={p.kind ? FolderIcon : FileTextIcon} label={pageTitle(p)} onSelect={() => onMove(p.id)} />
      ))}
      {!root && targets.length === 0 && <DropdownEmpty>Nowhere else</DropdownEmpty>}
    </>
  );
}
