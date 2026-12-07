import { XIcon } from "lucide-react";
import { useState } from "react";
import { accountName, type Account, type Api } from "../src/contracts.ts";
import { api } from "./api.ts";
import { PlatformIcon, ROW } from "./filters.tsx";
import { SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type Plugin = Api["GET /api/plugins"]["out"][number];
const number = new Intl.NumberFormat();

/** The accounts syncing right now, above Settings; absent when none are. */
export function Syncing({ accounts = [], plugins, onOpen }: { accounts?: Account[]; plugins: Plugin[]; onOpen(plugin: string): void }) {
  const syncing = accounts.filter((a) => a.status === "syncing");
  if (!syncing.length) return null;
  return (
    // Full-bleed hairline; past three rows it scrolls, with half a row peeking, so the lists above keep their room.
    <SidebarMenu className="-mx-2 w-auto max-h-[7.5rem] gap-0 overflow-y-auto border-t px-2 pt-2">
      {syncing.map((a) => (
        <Row key={a.id} account={a} plugin={plugins.find((p) => p.id === a.plugin) ?? { id: a.plugin, name: a.plugin, canFetch: false }} onOpen={onOpen} />
      ))}
    </SidebarMenu>
  );
}

// Unmounts once the account stops syncing, which also clears `stopping`.
function Row({ account: a, plugin, onOpen }: { account: Account; plugin: Plugin; onOpen(plugin: string): void }) {
  const [stopping, setStopping] = useState(false);
  const { feed, fresh, full } = a.progress ?? {};
  const [what, count] = full ? ["Full posts", `${number.format(full.done)} of ${number.format(full.done + full.left)}`] : [feed ?? accountName(a, plugin.name), fresh === undefined ? "" : number.format(fresh)];
  const stop = () => {
    setStopping(true);
    api("POST /api/accounts/:id/cancel", { id: a.id }).catch((e) => {
      setStopping(false);
      throw e; // to the app's error toast
    });
  };
  // The ✕ takes the count's place on hover; while stopping, a spinner holds it until the account goes idle.
  const reveal = "group-focus-within/menu-item:invisible group-hover/menu-item:invisible pointer-coarse:invisible";
  return (
    <SidebarMenuItem className={stopping ? "opacity-64" : undefined}>
      <SidebarMenuButton className={cn(ROW, "group-has-data-[sidebar=menu-action]/menu-item:pe-2")} onClick={() => onOpen(a.plugin)}>
        {/* The favicon names the platform, leaving the width to what it is reading. */}
        <PlatformIcon plugin={plugin} className="animate-pulse" />
        <span className="sr-only">{accountName(a, plugin.name)}</span>
        <span className="min-w-0 flex-1 truncate">{what}</span>
        <span className={cn("text-muted-foreground text-xs tabular-nums", stopping ? "invisible" : reveal)}>{count}</span>
      </SidebarMenuButton>
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuAction
              className={cn("right-1.5", !stopping && "opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 pointer-coarse:opacity-100")}
              aria-label="Stop sync"
              disabled={stopping}
              onClick={stop}
            />
          }
        >
          {stopping ? <Spinner /> : <XIcon />}
        </TooltipTrigger>
        <TooltipPopup>Stop sync</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
