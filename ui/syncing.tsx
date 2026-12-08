import { MonitorSmartphoneIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { accountName, type Account, type Api, type DeviceSyncProgress } from "../src/contracts.ts";
import { api } from "./api.ts";
import { syncPhase } from "./devices.tsx";
import { PlatformIcon } from "./filters.tsx";
import { SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@/components/fluid/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/fluid/tooltip";
import { cn } from "@/lib/utils";

type Plugin = Api["GET /api/plugins"]["out"][number];
const number = new Intl.NumberFormat();

/** The accounts and the device sync running right now, above Settings; absent when none are. */
export function Syncing({ accounts = [], device, plugins, onOpen }: { accounts?: Account[]; device?: DeviceSyncProgress | null; plugins: Plugin[]; onOpen(section: string): void }) {
  const syncing = accounts.filter((a) => a.status === "syncing");
  if (!syncing.length && !device) return null;
  return (
    // Full-bleed hairline; past three rows it scrolls, with half a row peeking, so the lists above keep their room.
    <SidebarMenu className="-mx-2 w-auto max-h-[7.5rem] gap-0 overflow-y-auto border-t px-2 pt-2">
      {device && <DeviceRow progress={device} onOpen={() => onOpen("devices")} />}
      {syncing.map((a) => (
        <Row key={a.id} account={a} plugin={plugins.find((p) => p.id === a.plugin) ?? { id: a.plugin, name: a.plugin, canFetch: false }} onOpen={onOpen} />
      ))}
    </SidebarMenu>
  );
}

function DeviceRow({ progress, onOpen }: { progress: DeviceSyncProgress; onOpen(): void }) {
  const { label, fraction } = syncPhase(progress);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton onClick={onOpen}>
        <MonitorSmartphoneIcon className="size-4 shrink-0 animate-pulse" />
        <span className="sr-only">Device sync</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {fraction !== undefined && <span className="text-muted-foreground text-xs tabular-nums">{Math.round(fraction * 100)}%</span>}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

// Unmounts once the account stops syncing, which also clears `stopping`.
function Row({ account: a, plugin, onOpen }: { account: Account; plugin: Plugin; onOpen(plugin: string): void }) {
  const [stopping, setStopping] = useState(false);
  const { feed, seen, fresh = 0, full } = a.progress ?? {};
  const what = full ? "Full posts" : (feed ?? accountName(a, plugin.name));
  // The items checked count up even when none are new; the new ones stand out beside them.
  const count = full
    ? `${number.format(full.done)} of ${number.format(full.done + full.left)}`
    : seen !== undefined && (
        <>
          {fresh > 0 && <span className="text-foreground">+{number.format(fresh)}</span>}
          {number.format(seen)}
        </>
      );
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
      <SidebarMenuButton onClick={() => onOpen(a.plugin)}>
        {/* The favicon names the platform, leaving the width to what it is reading. */}
        <PlatformIcon plugin={plugin} className="animate-pulse" />
        <span className="sr-only">{accountName(a, plugin.name)}</span>
        <span className="min-w-0 flex-1 truncate">{what}</span>
        <span className={cn("flex gap-1.5 text-muted-foreground text-xs tabular-nums", stopping ? "invisible" : reveal)}>{count}</span>
      </SidebarMenuButton>
      <Tooltip content="Stop sync">
        <SidebarMenuAction
          className={cn(!stopping && "opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 pointer-coarse:opacity-100")}
          aria-label="Stop sync"
          disabled={stopping}
          onClick={stop}
        >
          {stopping ? <Spinner /> : <XIcon />}
        </SidebarMenuAction>
      </Tooltip>
    </SidebarMenuItem>
  );
}
