import { BotIcon, ChevronLeftIcon, HardDriveIcon, KeyboardIcon, MonitorSmartphoneIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Account, Api, AppEvent } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Connections } from "./connections.tsx";
import { Devices, HostedAccount } from "./devices.tsx";
import { Keyboard } from "./keyboard.tsx";
import { PlatformIcon } from "./filters.tsx";
import { cue, Platform, type Plugin, type Update } from "./integrations.tsx";
import { EngineIcon, EnginePane, engineCue, SearchPane, useSearch } from "./search.tsx";
import { AddPlatform } from "./store.tsx";
import { runtime } from "./runtime.ts";
import { Storage } from "./storage.tsx";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/fluid/dialog";
import { Switch } from "@/components/fluid/switch";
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

/** Search, platforms, keys and storage in one dialog; `section` (a plugin id, "search", "keyboard", "storage" or "add") picks the pane it opens on. */
export function Settings({ open, onOpenChange, ...props }: Props & { open: boolean; onOpenChange(open: boolean): void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="flex h-[min(640px,calc(100dvh-2rem))] overflow-hidden p-0 max-sm:h-[calc(100dvh-3rem)]" finalFocus={() => (opener?.isConnected ? opener : true)} closeClassName="end-5 top-7 rounded-full">
        {/* Hosted, the server holds no platforms, search models or disk of its own: the account is all there is to set. */}
        {runtime.hosted ? <HostedAccount plugins={props.plugins} email={runtime.email} /> : <Panes {...props} />}
      </DialogContent>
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
  // A browser reads local bookmarks. A platform signs in, syncs or imports, or already has an account; the rest only read a pasted link.
  const browsers = list.filter((p) => p.browser);
  const platforms = list.filter((p) => !p.browser && (has(p) || p.loginUrl || p.canSync || p.canImport));
  const handlers = list.filter((p) => !p.browser && !platforms.includes(p));

  const [tab, setTab] = useState(section ?? list[0]?.id ?? "storage");
  const [opened, setOpened] = useState(!!section); // on a narrow window: the pane, else the list
  const [waiting, setWaiting] = useState<string[]>([]); // accounts whose sign-in window this dialog opened
  useEffect(() => setWaiting((ids) => ids.filter((id) => accounts.some((a) => a.id === id && a.status === "needs_auth"))), [accounts]);

  const update: Update = (id, body) => api("PATCH /api/accounts/:id", { id, body }).then((account) => apply({ type: "account", account }));
  const search = useSearch();
  // Enabled engines first, then A to Z, as platforms.
  const engines = search.engines.toSorted((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  const signIn = (account: Account) => {
    setWaiting((ids) => [...ids, account.id]);
    apply({ type: "account", account });
  };

  // after: a cue left of the switch, which only toggleable rows have.
  const row = (value: string, icon: ReactNode, label: string, after?: ReactNode, dim?: boolean, toggle?: { label: string; on: boolean; onToggle(): void }) => (
    <div key={value} className="relative">
      <TabsPrimitive.Tab
        value={value}
        onClick={() => setOpened(true)}
        className="flex h-8 w-full max-sm:h-10 items-center gap-2.5 rounded-lg px-2 font-medium text-[13px] text-muted-foreground outline-none transition-colors duration-80 hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-active:bg-active data-active:text-foreground [&_svg]:size-4"
      >
        <span className={cn("contents", dim && "*:opacity-48")}>
          {icon}
          <span className="truncate">{label}</span>
        </span>
        {after && <span className={cn("ms-auto flex", toggle && "me-10")}>{after}</span>}
      </TabsPrimitive.Tab>
      {toggle && <Switch className="absolute end-2 top-1/2 -translate-y-1/2 p-0 [&>span:last-child]:sr-only" size="compact" checked={toggle.on} label={toggle.label} onToggle={toggle.onToggle} />}
    </div>
  );

  const entry = (p: Plugin) => row(p.id, <PlatformIcon plugin={p} />, p.name, cue(accounts.filter((a) => a.plugin === p.id), waiting));

  return (
    <Tabs value={tab} onValueChange={setTab} orientation="vertical" className="min-h-0 flex-1 gap-0">
      <nav className={cn("flex w-60 shrink-0 flex-col gap-5 overflow-y-auto border-e bg-sidebar p-3 max-sm:w-full max-sm:border-0 sm:pt-6", opened && "max-sm:hidden")}>
        <DialogTitle className="flex h-10 items-center px-2 font-semibold text-base">Settings</DialogTitle>
        <TabsPrimitive.List activateOnFocus className="grid grid-cols-1 gap-5">
          <div className="grid grid-cols-1 gap-0.5">
            <Heading>App</Heading>
            {row("storage", <HardDriveIcon />, "Storage")}
            {row("connections", <BotIcon />, "AI connections")}
            {row("devices", <MonitorSmartphoneIcon />, "Devices")}
            {row("keyboard", <KeyboardIcon />, "Keyboard")}
          </div>
          <div className="grid grid-cols-1 gap-0.5">
            <Heading>Search</Heading>
            {row("search", <SearchIcon />, "Search")}
            {engines.map((e) => row(`search:${e.id}`, <EngineIcon engine={e} />, e.name, engineCue(e), !e.enabled, { label: `Use ${e.name}`, on: e.enabled, onToggle: () => search.toggle(e) }))}
            {row("add-search", <PlusIcon />, "Add search plugin")}
          </div>
          <div className="grid grid-cols-1 gap-0.5">
            <Heading>Platforms</Heading>
            {row("add", <PlusIcon />, "Add platform")}
            {platforms.map(entry)}
          </div>
          {browsers.length > 0 && (
            <div className="grid grid-cols-1 gap-0.5">
              <Heading>Browsers</Heading>
              {browsers.map(entry)}
            </div>
          )}
          {handlers.length > 0 && (
            <div className="grid grid-cols-1 gap-0.5">
              <Heading>Sources</Heading>
              {handlers.map(entry)}
            </div>
          )}
        </TabsPrimitive.List>
      </nav>

      <div className={cn("flex min-w-0 flex-1 flex-col", !opened && "max-sm:hidden")}>
        <Button variant="ghost" size="compact" className="ms-3 mt-3 self-start sm:hidden" leadingIcon={ChevronLeftIcon} onClick={() => setOpened(false)}>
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
          <SearchPane search={search} />
        </TabsPanel>
        {engines.map((e) => (
          <TabsPanel key={e.id} value={`search:${e.id}`} className={PANEL}>
            <EnginePane engine={e} search={search} />
          </TabsPanel>
        ))}
        <TabsPanel value="add-search" className={PANEL}>
          <AddPlatform search plugins={engines} accounts={accounts} open={(id) => setTab(`search:${id}`)} signIn={signIn} />
        </TabsPanel>
        <TabsPanel value="connections" className={PANEL}>
          <Connections />
        </TabsPanel>
        <TabsPanel value="devices" className={PANEL}>
          <Devices plugins={plugins} />
        </TabsPanel>
        <TabsPanel value="keyboard" className={PANEL}>
          <Keyboard />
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
