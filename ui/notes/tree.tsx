import { ChevronDownIcon, ChevronRightIcon, FileTextIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { ROW } from "../filters.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

const OPEN = "bookmarkest.open-pages"; // also holds NOTES when the whole section is folded
const NOTES = "#notes";
const INDENT = 12; // px per level, up to MAX_DEPTH levels so deep rows keep room for their title
const MAX_DEPTH = 6;
const ACTION = "opacity-0 group-hover/menu-item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 text-muted-foreground hover:text-foreground";

const read = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(OPEN) ?? "[]");
  } catch {
    return [];
  }
};

/** The sidebar's "Notes" section: every page as a tree, folded per page. */
export function NotesTree({ selected }: { selected?: string }) {
  const pages = usePages() ?? [];
  const { setOpenMobile } = useSidebar();
  const [opened, setOpened] = useState(read);
  const [deleting, setDeleting] = useState<PageSummary>();

  const children = new Map<string | undefined, PageSummary[]>();
  const order = (a: PageSummary, b: PageSummary) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  for (const p of [...pages].sort(order)) children.set(p.parentId, [...(children.get(p.parentId) ?? []), p]);
  // The branch holding the selected page always shows it.
  const forced = new Set<string>();
  for (let p = pages.find((x) => x.id === selected); p?.parentId; p = pages.find((x) => x.id === p!.parentId)) forced.add(p.parentId);
  const sectionOpen = !opened.includes(NOTES);

  const save = (next: string[]) => {
    setOpened(next);
    try {
      localStorage.setItem(OPEN, JSON.stringify(next));
    } catch {}
  };
  const toggle = (id: string) => save(opened.includes(id) ? opened.filter((x) => x !== id) : [...opened, id]);
  const go = (id?: string) => {
    openPage(id);
    setOpenMobile(false);
  };
  const create = async (parentId?: string) => {
    const page = await api("POST /api/pages", { body: { parentId } });
    if (parentId && !opened.includes(parentId)) save([...opened, parentId]);
    go(page.id);
  };
  const remove = async (p: PageSummary) => {
    const { ids } = await api("DELETE /api/pages/:id", { id: p.id });
    if (selected && ids.includes(selected)) go(p.parentId);
  };
  // Depth-first with an explicit stack: page trees can be deeper than the JS call stack.
  const walk = (parentId: string | undefined, enter: (p: PageSummary) => boolean) => {
    const out: { p: PageSummary; depth: number }[] = [];
    const stack = (children.get(parentId) ?? []).map((p) => ({ p, depth: 0 })).reverse();
    for (let row = stack.pop(); row; row = stack.pop()) {
      const depth = row.depth;
      out.push(row);
      if (enter(row.p)) stack.push(...(children.get(row.p.id) ?? []).map((p) => ({ p, depth: depth + 1 })).reverse());
    }
    return out;
  };
  const isOpen = (id: string) => children.has(id) && (opened.includes(id) || forced.has(id));

  const rows = walk(undefined, (p) => isOpen(p.id)).map(({ p, depth }) => {
    const kids = children.has(p.id);
    const open = isOpen(p.id);
    const inset = Math.min(depth, MAX_DEPTH) * INDENT;
    return (
      <SidebarMenuItem key={p.id}>
        <SidebarMenuButton
          className={cn(ROW, "group/row pe-2! group-hover/menu-item:pe-14!")}
          style={{ paddingInlineStart: 8 + inset }}
          isActive={p.id === selected}
          aria-current={p.id === selected ? "page" : undefined}
          onClick={() => go(p.id)}
        >
          {/* With sub-pages, the chevron takes the icon's place while the row is hovered. */}
          <span className={cn("grid size-4 shrink-0 place-items-center text-muted-foreground", kids && "group-hover/row:invisible pointer-coarse:invisible")}>
            {p.icon ? <span className="text-sm leading-none">{p.icon}</span> : <FileTextIcon className="size-4" />}
          </span>
          <span className="min-w-0 flex-1 truncate">{pageTitle(p)}</span>
        </SidebarMenuButton>
        {kids && (
          <SidebarMenuAction
            className="right-auto opacity-0 hover:opacity-100 focus-visible:opacity-100 peer-hover/menu-button:opacity-100 pointer-coarse:opacity-100"
            style={{ left: 6 + inset }}
            aria-label={pageTitle(p)}
            aria-expanded={open}
            onClick={() => toggle(p.id)}
          >
            <ChevronRightIcon className={cn(open && "rotate-90")} />
          </SidebarMenuAction>
        )}
        <SidebarMenuAction className={cn(ACTION, "right-7")} aria-label="Delete page" title="Delete page" onClick={() => setDeleting(p)}>
          <Trash2Icon />
        </SidebarMenuAction>
        <SidebarMenuAction className={ACTION} aria-label="Add sub-page" title="Add sub-page" onClick={() => create(p.id)}>
          <PlusIcon />
        </SidebarMenuAction>
      </SidebarMenuItem>
    );
  });

  const n = deleting ? walk(deleting.id, () => true).length : 0;
  return (
    <SidebarGroup className="max-h-[40%] shrink-0">
      <div className="flex items-center justify-between">
        <SidebarGroupLabel
          render={<button type="button" aria-expanded={sectionOpen} onClick={() => toggle(NOTES)} />}
          className="w-fit gap-1 text-muted-foreground hover:text-foreground"
        >
          Notes
          <ChevronDownIcon className={cn("size-3", !sectionOpen && "-rotate-90")} />
        </SidebarGroupLabel>
        <Button
          variant="ghost"
          size="icon-xs"
          className="me-1 text-muted-foreground hover:text-foreground"
          aria-label="New page"
          title="New page"
          onClick={() => create()}
        >
          <PlusIcon />
        </Button>
      </div>
      {sectionOpen && <SidebarMenu className="min-h-0 gap-0 overflow-y-auto">{rows}</SidebarMenu>}
      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(undefined)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting && pageTitle(deleting)}”?</AlertDialogTitle>
            {n > 0 && <AlertDialogDescription>{n === 1 ? "Its sub-page goes with it." : `Its ${n} sub-pages go with it.`}</AlertDialogDescription>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" onClick={() => (remove(deleting!), setDeleting(undefined))}>
              Delete page
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarGroup>
  );
}
