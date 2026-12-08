import { ArchiveIcon, EllipsisIcon, NotebookPenIcon, ShuffleIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Rediscovered } from "../src/contracts.ts";
import { api } from "./api.ts";
import { bulk } from "./bulk.tsx";
import { clip, PagePicker } from "./clip.tsx";
import { PlatformIcon } from "./filters.tsx";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownSub, DropdownSubContent, DropdownSubTrigger, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/fluid/sidebar";

type Plugin = { id: string; name: string; loginUrl?: string; site?: string };

/** The sidebar's "Rediscover": a few older saves to open, archive or send to a note; shuffle deals another few. */
export function RediscoverGroup({ plugins }: { plugins: Plugin[] }) {
  const [seed, setSeed] = useState(() => new Date().toISOString().slice(0, 10)); // the same few all day, until shuffled
  const [list, setList] = useState<Rediscovered[]>([]);
  const { setOpenMobile } = useSidebar();
  useEffect(() => void api("GET /api/rediscover", { query: { seed } }).then(setList), [seed]);
  if (!list.length) return null;

  const drop = (id: string) => setList((all) => all.filter((b) => b.id !== id));
  const open = (b: Rediscovered) => {
    dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: b.id }));
    setOpenMobile(false);
  };
  return (
    <SidebarGroup>
      <div className="flex items-center">
        <SidebarGroupLabel>Rediscover</SidebarGroupLabel>
        <Button variant="ghost" size="icon-xs" className="ms-auto me-1 text-muted-foreground hover:text-foreground" aria-label="Shuffle" title="Shuffle" onClick={() => setSeed(crypto.randomUUID())}>
          <ShuffleIcon />
        </Button>
      </div>
      <SidebarMenu className="gap-0">
        {list.map((b) => (
          <SidebarMenuItem key={b.id}>
            <SidebarMenuButton onClick={() => open(b)}>
              <PlatformIcon plugin={plugins.find((p) => p.id === b.plugin) ?? { id: b.plugin, name: b.plugin }} />
              <span className="min-w-0 flex-1 truncate" title={b.title || b.url}>{b.title || b.url}</span>
            </SidebarMenuButton>
            <DropdownMenu>
              <SidebarMenuAction showOnHover render={<DropdownTrigger />} aria-label={`More for ${b.title || b.url}`} title="More">
                <EllipsisIcon />
              </SidebarMenuAction>
              <DropdownContent align="start" className="w-48">
                <MenuItem index={0} icon={ArchiveIcon} label="Archive" onSelect={() => void bulk({ ids: [b.id], archived: true }).then(() => drop(b.id))} />
                <DropdownSub>
                  <DropdownSubTrigger index={1} icon={NotebookPenIcon} label="Add to note" />
                  <DropdownSubContent className="w-64">
                    <PagePicker title={b.title || b.url} onPick={(to) => void clip(b, b.title || b.url, to, () => {})} />
                  </DropdownSubContent>
                </DropdownSub>
              </DropdownContent>
            </DropdownMenu>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}
