import { ChevronLeftIcon, HardDriveIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Account, Api, AppEvent } from "../src/contracts.ts";
import { api } from "./api.ts";
import { PlatformIcon } from "./filters.tsx";
import { cue, Platform, type Plugin, type Update } from "./integrations.tsx";
import { Search } from "./search.tsx";
import { AddPlatform } from "./store.tsx";
import { Storage } from "./storage.tsx";
import { Button } from "@/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsPanel, TabsPrimitive } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

type Props = { accounts: Api["GET /api/accounts"]["out"]; plugins: Plugin[]; apply(e: AppEvent): void; section?: string };

// WebKit does not focus a clicked button, so the dialog cannot tell what opened it: note the last control pressed outside a dialog and give focus back to it on close.
let opener: HTMLElement | null = null;
const note = (e: Event) => {
  const control = (e.target as Element).closest?.<HTMLElement>("button, a, input");
  if (control && !control.closest("[role=dialog], [role=alertdialog]")) opener = control;
};
addEventListener("pointerdown", note, true);
addEventListener("keydown", note, true);

/** Platforms and storage in one dialog; `section` (a plugin id, "storage" or "add") picks the pane it opens on. */
export function Settings({ open, onOpenChange, ...props }: Props & { open: boolean; onOpenChange(open: boolean): void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="row-start-1 row-end-4 h-[min(640px,calc(100dvh-2rem))] max-w-220 self-center overflow-hidden max-sm:h-[calc(100dvh-3rem)]" finalFocus={() => opener?.isConnected ? opener : true} closeProps={{ className: "absolute end-3 top-3 rounded-full before:rounded-full sm:end-5 sm:top-7" }}>
        <Panes {...props} />
      </DialogPopup>
    </Dialog>
  );
}

// Mounted on every open, so `section` seeds the state.
function Panes({ accounts, plugins, apply, section }: Props) {
  // Accounts whose plugin file is gone still get a row, so they can be removed.
  const byId = new Map(plugins.map((p) => [p.id, p]));
  for (const a of accounts) if (!byId.has(a.plugin)) byId.set(a.plugin, { id: a.plugin, name: a.plugin });
  // Platforms with an account first, then A to Z.
  const has = (p: { id: string }) => accounts.some((a) => a.plugin === p.id);
  const list = [...byId.values()].sort((a, b) => Number(has(b)) - Number(has(a)) || a.name.localeCompare(b.name));

  const [tab, setTab] = useState(section ?? list[0]?.id ?? "storage");
  const [opened, setOpened] = useState(!!section); // on a narrow window: the pane, else the list
  const [waiting, setWaiting] = useState<string[]>([]); // accounts whose sign-in window this dialog opened
  useEffect(() => setWaiting((ids) => ids.filter((id) => accounts.some((a) => a.id === id && a.status === "needs_auth"))), [accounts]);

  const update: Update = (id, body) => api("PATCH /api/accounts/:id", { id, body }).then((account) => apply({ type: "account", account }));
  const signIn = (account: Account) => {
    setWaiting((ids) => [...ids, account.id]);
    apply({ type: "account", account });
  };

  const row = (value: string, icon: ReactNode, label: string, after?: ReactNode, dim?: boolean) => (
    <TabsPrimitive.Tab
      value={value}
      onClick={() => setOpened(true)}
      className="flex h-8 w-full max-sm:h-10 items-center gap-2.5 rounded-lg px-2 font-medium text-muted-foreground text-sm outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-active:bg-accent data-active:text-foreground [&_svg]:size-4"
    >
      <span className={cn("contents", dim && "*:opacity-48")}>
        {icon}
        <span className="truncate">{label}</span>
      </span>
      {after}
    </TabsPrimitive.Tab>
  );

  return (
    <Tabs value={tab} onValueChange={setTab} orientation="vertical" className="min-h-0 flex-1 gap-0">
      <nav className={cn("flex w-60 shrink-0 flex-col gap-5 overflow-y-auto border-e bg-sidebar p-3 max-sm:w-full max-sm:border-0 sm:pt-6", opened && "max-sm:hidden")}>
        <DialogTitle className="flex h-10 items-center px-2 font-semibold text-base">Settings</DialogTitle>
        <TabsPrimitive.List activateOnFocus className="grid grid-cols-1 gap-5">
          <div className="grid grid-cols-1 gap-0.5">
            <Heading>Platforms</Heading>
            {list.map((p) => {
              const own = accounts.filter((a) => a.plugin === p.id);
              const on = own.some((a) => a.enabled);
              return (
                <div key={p.id} className="relative">
                  {row(p.id, <PlatformIcon plugin={p} />, p.name, <span className="ms-auto me-10 flex">{cue(own, waiting)}</span>, own.length > 0 && !on)}
                  {own.length > 0 && (
                    <Switch
                      className="absolute end-2 top-1/2 -translate-y-1/2"
                      checked={on}
                      tabIndex={0} // inside the tab list Base UI leaves it out of the Tab order
                      aria-label={`Sync ${p.name}`}
                      onCheckedChange={(enabled) => own.forEach((a) => a.enabled !== enabled && update(a.id, { enabled }))}
                    />
                  )}
                </div>
              );
            })}
            {row("add", <PlusIcon />, "Add platform")}
          </div>
          <div className="grid grid-cols-1 gap-0.5">
            <Heading>App</Heading>
            {row("search", <SearchIcon />, "Search")}
            {row("storage", <HardDriveIcon />, "Storage")}
          </div>
        </TabsPrimitive.List>
      </nav>

      <div className={cn("flex min-w-0 flex-1 flex-col", !opened && "max-sm:hidden")}>
        <Button variant="ghost" size="sm" className="ms-3 mt-3 sm:hidden" onClick={() => setOpened(false)}>
          <ChevronLeftIcon />
          Settings
        </Button>
        {list.map((p) => (
          <TabsPanel key={p.id} value={p.id} className={PANEL}>
            <Platform plugin={p} accounts={accounts.filter((a) => a.plugin === p.id)} all={accounts} plugins={list} waiting={waiting} update={update} signIn={signIn} apply={apply} />
          </TabsPanel>
        ))}
        <TabsPanel value="add" className={PANEL}>
          <AddPlatform plugins={list} accounts={accounts} open={setTab} signIn={signIn} />
        </TabsPanel>
        <TabsPanel value="search" className={PANEL}>
          <Search />
        </TabsPanel>
        <TabsPanel value="storage" className={PANEL}>
          <Storage accounts={accounts} plugins={plugins} />
        </TabsPanel>
      </div>
    </Tabs>
  );
}

// A pane fills the column; its own header stays put and its content scrolls.
const PANEL = "flex min-h-0 flex-col";

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="flex h-7 items-center px-2 font-medium text-muted-foreground text-xs">{children}</h3>;
}
