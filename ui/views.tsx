import { EllipsisIcon, ListFilterIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { SmartView } from "../src/contracts.ts";
import { api } from "./api.ts";
import { NameRow, NEW } from "./collections.tsx";
import { Choice } from "./filters.tsx";
import { navigate, parse, serialize, useNav } from "./url.ts";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/fluid/sidebar";

let views: SmartView[] = [];
const listeners = new Set<() => void>();

/** The saved searches. Reloaded on the server's "views" event. */
export const loadViews = () =>
  api("GET /api/views").then((next) => {
    views = next;
    listeners.forEach((l) => l());
  });
export const useViews = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => views);

/** Shows a saved search's results. */
export function openView(v: SmartView) {
  const { filters, q, sort } = parse(v.query);
  navigate({ filters, q, sort, page: undefined, post: undefined });
}

/** The sidebar's "Smart views": each saved search with its live count, to open, rename or delete; "+" saves the search on screen. */
export function ViewsGroup() {
  const list = useViews();
  const nav = useNav();
  const { setOpenMobile } = useSidebar();
  const current = nav.page ? "" : serialize({ filters: nav.filters, q: nav.q, sort: nav.sort }).slice(1);
  const [naming, setNaming] = useState<string>(); // a view's id, or NEW
  if (!list.length && !current) return null; // nothing saved and nothing to save

  const name = (value: string, v?: SmartView) => {
    setNaming(undefined);
    if (!value || value === v?.name) return;
    const saved = v ? api("PATCH /api/views/:id", { id: v.id, body: { name: value } }) : api("POST /api/views", { body: { name: value, query: current } });
    void saved.then(loadViews);
  };
  const open = (v: SmartView) => {
    openView(v);
    setOpenMobile(false);
  };
  const field = (v?: SmartView) => <NameRow key={v?.id ?? NEW} icon={ListFilterIcon} label="View name" value={v?.name} onDone={(value) => name(value, v)} />;
  return (
    <SidebarGroup>
      <div className="flex items-center">
        <SidebarGroupLabel>Smart views</SidebarGroupLabel>
        {current && (
          <Button variant="ghost" size="icon-xs" className="ms-auto me-1 text-muted-foreground hover:text-foreground" aria-label="Save this search" title="Save this search" onClick={() => setNaming(NEW)}>
            <PlusIcon />
          </Button>
        )}
      </div>
      <SidebarMenu className="gap-0">
        {list.map((v) =>
          naming === v.id ? (
            field(v)
          ) : (
            <SidebarMenuItem key={v.id}>
              <SidebarMenuButton icon={ListFilterIcon} isActive={current === v.query} aria-pressed={current === v.query} onClick={() => open(v)}>
                <Choice name={v.name} count={v.count} />
              </SidebarMenuButton>
              <DropdownMenu>
                <SidebarMenuAction showOnHover render={<DropdownTrigger />} aria-label={`More for ${v.name}`} title="More">
                  <EllipsisIcon />
                </SidebarMenuAction>
                <DropdownContent align="start" className="w-44">
                  <MenuItem index={0} icon={PencilIcon} label="Rename" onSelect={() => setNaming(v.id)} />
                  <MenuItem index={1} icon={Trash2Icon} label="Delete" destructive onSelect={() => void api("DELETE /api/views/:id", { id: v.id }).then(loadViews)} />
                </DropdownContent>
              </DropdownMenu>
            </SidebarMenuItem>
          ),
        )}
        {naming === NEW && field()}
      </SidebarMenu>
    </SidebarGroup>
  );
}
