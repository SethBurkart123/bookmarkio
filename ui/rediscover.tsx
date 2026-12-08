import { ArchiveIcon, HistoryIcon, NotebookPenIcon, ShuffleIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Rediscovered } from "../src/contracts.ts";
import { api } from "./api.ts";
import { bulk } from "./bulk.tsx";
import { clip, PagePicker } from "./clip.tsx";
import { PlatformIcon } from "./filters.tsx";
import { date } from "./grid.tsx";
import { navigate } from "./url.ts";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/fluid/sidebar";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";

type Plugin = { id: string; name: string; loginUrl?: string; site?: string };

export const REDISCOVER = "rediscover"; // its value of the address's page

/** The sidebar row that opens Rediscover. */
export function RediscoverItem({ selected }: { selected: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton icon={HistoryIcon} isActive={selected} aria-current={selected ? "page" : undefined} onClick={() => (navigate({ page: REDISCOVER, post: undefined }), setOpenMobile(false))}>
        Rediscover
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Older saves not opened in a month, dealt a dozen at a time: open, send to a note or archive each; shuffle deals another dozen. */
export function Rediscover({ plugins }: { plugins: Plugin[] }) {
  const [seed, setSeed] = useState(() => new Date().toISOString().slice(0, 10)); // the same dozen all day, until shuffled
  const [list, setList] = useState<Rediscovered[]>();
  useEffect(() => void api("GET /api/rediscover", { query: { seed } }).then(setList), [seed]);
  const drop = (id: string) => setList((all) => all?.filter((b) => b.id !== id));
  const open = (id: string) => dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: id }));

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4 md:p-6">
        <div className="flex items-center gap-2">
          <h1 className="font-semibold text-lg">Rediscover</h1>
          <Button variant="secondary" size="compact" leadingIcon={ShuffleIcon} className="ms-auto" onClick={() => setSeed(crypto.randomUUID())}>
            Shuffle
          </Button>
        </div>
        {list && !list.length && (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>Nothing older to resurface yet. Saves you haven't opened in a month show up here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
          {list?.map((b) => {
            const name = b.title || b.text || b.url;
            return (
              <article key={b.id} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
                <button type="button" className="flex min-w-0 flex-1 flex-col gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md" onClick={() => open(b.id)}>
                  <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
                    <PlatformIcon plugin={plugins.find((p) => p.id === b.plugin) ?? { id: b.plugin, name: b.plugin }} />
                    <span className="truncate">{new URL(b.url).hostname.replace(/^www\./, "")}</span>
                    <time dateTime={b.savedAt} className="ms-auto shrink-0">Saved {date(b.savedAt)}</time>
                  </span>
                  <span className={b.title ? "line-clamp-2 font-medium text-sm" : "line-clamp-3 text-sm"}>{name}</span>
                </button>
                <div className="flex items-center gap-1">
                  <Button variant="tertiary" size="xs" onClick={() => open(b.id)}>Open</Button>
                  <DropdownMenu>
                    <DropdownTrigger render={<Button variant="ghost" size="xs" leadingIcon={NotebookPenIcon} />}>Clip</DropdownTrigger>
                    <DropdownContent align="start" className="w-64">
                      <PagePicker title={name} onPick={(to) => void clip(b, name, to, () => {})} />
                    </DropdownContent>
                  </DropdownMenu>
                  <Button variant="ghost" size="icon-xs" className="ms-auto text-muted-foreground" aria-label="Archive" title="Archive" onClick={() => void bulk({ ids: [b.id], archived: true }).then(() => drop(b.id))}>
                    <ArchiveIcon />
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
