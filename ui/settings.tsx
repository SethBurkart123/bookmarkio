import { BotIcon, ChevronLeftIcon, DownloadIcon, HardDriveIcon, KeyboardIcon, MonitorSmartphoneIcon, PlusIcon, SearchIcon } from "lucide-react";
import { flushSync } from "react-dom";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Account, Api, AppEvent } from "../src/contracts.ts";
import { settingMatch } from "../src/fuzzy-match";
import { api } from "./api.ts";
import { navigate } from "./url.ts";
import { Connections } from "./connections.tsx";
import { Devices, HostedAccount } from "./devices.tsx";
import { Keyboard } from "./keyboard.tsx";
import { KeyCaps } from "@/lib/key-cap";
import { combo, matchesBinding, run, useAction, useCaps } from "./shortcuts.ts";
import { PlatformIcon } from "./filters.tsx";
import { cue, Platform, type Plugin, type Update } from "./integrations.tsx";
import { EngineIcon, EnginePane, engineCue, SearchPane, useSearch } from "./search.tsx";
import { AddPlatform } from "./store.tsx";
import { runtime } from "./runtime.ts";
import { Storage } from "./storage.tsx";
import { Updates } from "./updates.tsx";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/fluid/dialog";
import { Switch } from "@/components/fluid/switch";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/fluid/sidebar";
import { cn } from "@/lib/utils";

type Entry = { value: string; icon: ReactNode; label: string; after?: ReactNode; dim?: boolean; toggle?: { label: string; on: boolean; onToggle(): void } };
type Hit = { score: number; el: HTMLElement; tab: string; label: string };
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
      <DialogContent onKeyDown={e => {
        const target = e.target as HTMLElement;
        if (runtime.hosted || e.defaultPrevented || e.repeat || target.closest("[role=dialog], [role=alertdialog]") !== e.currentTarget) return;
        if (target.closest("input, textarea, select, [contenteditable], [role=combobox], [role=menu]")) return;
        if (matchesBinding(e.nativeEvent, combo("search"))) {
          e.preventDefault();
          run("search");
        }
      }} size="xl" className="flex h-[min(640px,calc(100dvh-2rem))] overflow-hidden p-0 max-sm:h-[calc(100dvh-3rem)]" finalFocus={() => (opener?.isConnected ? opener : true)} closeClassName="end-5 top-7 rounded-full">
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
  // A browser reads local bookmarks. A platform signs in, syncs, imports, captures in the extension, or already has an account; the rest only read a pasted link.
  const browsers = list.filter((p) => p.browser);
  const platforms = list.filter((p) => !p.browser && (has(p) || p.loginUrl || p.canSync || p.canImport || p.canCapture));
  const handlers = list.filter((p) => !p.browser && !platforms.includes(p));

  const tab = section ?? "storage"; // the address holds it, so a reload or Back returns to the pane
  const [opened, setOpened] = useState(!!section); // on a narrow window: the pane, else the list
  const [waiting, setWaiting] = useState<string[]>([]); // accounts whose sign-in window this dialog opened
  useEffect(() => setWaiting((ids) => ids.filter((id) => accounts.some((a) => a.id === id && a.status === "needs_auth"))), [accounts]);

  const update: Update = (id, body) => api("PATCH /api/accounts/:id", { id, body }).then((account) => apply({ type: "account", account }));
  const search = useSearch();
  // Enabled engines first, then A to Z, as platforms.
  const engines = search.engines.toSorted((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  const [query, setQuery] = useState("");
  const searchKeys = useCaps("search");
  const [hits, setHits] = useState<Hit[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  useAction("search", () => {
    flushSync(() => setOpened(false));
    inputRef.current?.focus();
    inputRef.current?.select();
  });
  const navRef = useRef<HTMLElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const signIn = (account: Account) => {
    setWaiting((ids) => [...ids, account.id]);
    apply({ type: "account", account });
  };

  const q = query.trim().toLowerCase();
  const matches = (text: string) => settingMatch(text, q);
  // While searching every pane is mounted, so the search reads the labels each one renders, plugin settings and shortcuts included.
  useEffect(() => {
    const panes = panesRef.current;
    if (!q || !panes) return setHits([]);
    const collect = () => {
      const found: Hit[] = [];
      for (const el of panes.querySelectorAll<HTMLElement>("[data-setting]")) {
        const label = el.dataset.setting || (el.querySelector("[data-setting-label]") ?? el).textContent.trim();
        const tab = el.closest<HTMLElement>("[data-tab]")!.dataset.tab!;
        const score = matches(label);
        if (score) found.push({ el, tab, label, score });
        for (const option of el.dataset.settingOptions?.split("\n") ?? []) {
          const optionScore = matches(option);
          if (optionScore > score) found.push({ el, tab, score: optionScore, label: label + " · " + option });
        }
      }
      setHits(found.sort((a, b) => b.score - a.score));
    };
    collect();
    const observer = new MutationObserver(collect);
    observer.observe(panes, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [q]);

  const go = (value: string) => {
    navigate({ settings: value }, "replace");
    setOpened(true);
  };
  const reveal = ({ el, tab }: Hit) => {
    flushSync(() => go(tab));
    el.scrollIntoView({ block: "center" });
    el.animate({ backgroundColor: ["var(--color-hover)", "transparent"] }, { duration: 1200, easing: "ease-out" });
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (hits[0]) reveal(hits[0]);
      else navRef.current?.querySelector<HTMLButtonElement>("[data-sidebar=menu-button]")?.click();
    }
    if (e.key === "ArrowDown") (navRef.current?.querySelector("[data-sidebar=menu-button]") as HTMLElement | null)?.focus();
    if (e.key !== "Escape" || !query) return;
    e.stopPropagation();
    setQuery("");
  };

  // after: a cue left of the switch, which only toggleable rows have.
  const row = (e: Entry) => (
    <SidebarMenuItem key={e.value}>
      <SidebarMenuButton isActive={e.value === tab} className="[&_svg]:size-4 [&_svg]:shrink-0" onClick={() => go(e.value)}>
        <span className={cn("contents", e.dim && "*:opacity-48")}>
          {e.icon}
          <span className="min-w-0 flex-1 truncate">{e.label}</span>
        </span>
        {e.after && <span className={cn("flex", e.toggle && "me-10")}>{e.after}</span>}
      </SidebarMenuButton>
      {e.toggle && <Switch className="absolute end-2 top-1/2 z-20 -translate-y-1/2 p-0 [&>span:last-child]:sr-only" size="compact" checked={e.toggle.on} label={e.toggle.label} onToggle={e.toggle.onToggle} />}
    </SidebarMenuItem>
  );
  // A matching setting sits under its pane, its label aligned with the pane's.
  const hitRow = (h: Hit, i: number) => (
    <SidebarMenuItem key={`${h.tab} ${i}`}>
      <SidebarMenuButton className="pl-8" onClick={() => reveal(h)}>
        {h.label}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
  const entry = (p: Plugin): Entry => ({ value: p.id, icon: <PlatformIcon plugin={p} />, label: p.name, after: cue(accounts.filter((a) => a.plugin === p.id), waiting) });
  const groups: [string, Entry[]][] = [
    ["App", [
      { value: "storage", icon: <HardDriveIcon />, label: "Storage" },
      { value: "updates", icon: <DownloadIcon />, label: "Updates" },
      { value: "connections", icon: <BotIcon />, label: "AI connections" },
      { value: "devices", icon: <MonitorSmartphoneIcon />, label: "Devices" },
      { value: "keyboard", icon: <KeyboardIcon />, label: "Keyboard" },
    ]],
    ["Search", [
      { value: "search", icon: <SearchIcon />, label: "Search" },
      ...engines.map((e) => ({ value: `search:${e.id}`, icon: <EngineIcon engine={e} />, label: e.name, after: engineCue(e), dim: !e.enabled, toggle: { label: `Use ${e.name}`, on: e.enabled, onToggle: () => search.toggle(e) } })),
      { value: "add-search", icon: <PlusIcon />, label: "Add search plugin" },
    ]],
    ["Platforms", [{ value: "add", icon: <PlusIcon />, label: "Add platform" }, ...platforms.map(entry)]],
    ["Browsers", browsers.map(entry)],
    ["Sources", handlers.map(entry)],
  ];
  const shown = groups.map(([title, entries]) => [title, entries.flatMap((e) => {
    const found = hits.filter((h) => h.tab === e.value);
    return !q || matches(e.label) || found.length ? [row(e), ...found.map(hitRow)] : [];
  })] as const).filter(([, rows]) => rows.length);

  // Each pane is mounted while it shows, and all of them while searching.
  const pane = (value: string, children: ReactNode) => (
    <div key={value} data-tab={value} hidden={value !== tab} className={PANEL}>
      {(q || value === tab) && children}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1">
      <nav ref={navRef} className={cn("flex w-60 shrink-0 flex-col gap-5 overflow-y-auto border-e bg-sidebar p-3 max-sm:w-full max-sm:border-0", opened && "max-sm:hidden")}>
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <label className="group/field flex h-8 w-full shrink-0 min-w-0 cursor-text items-center gap-2 rounded-lg border border-transparent bg-muted ps-2.5 pe-1.5 text-sm transition-colors focus-within:border-input focus-within:bg-background">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input ref={inputRef} aria-label="Search settings" placeholder="Search settings" className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} />
          <KeyCaps keys={searchKeys} className="group-focus-within/field:hidden" />
        </label>
        {shown.map(([title, rows]) => (
          <div key={title} className="grid grid-cols-1 gap-0.5">
            <Heading>{title}</Heading>
            <SidebarMenu>{rows}</SidebarMenu>
          </div>
        ))}
        {!shown.length && <p className="px-2 text-muted-foreground text-sm">No results</p>}
      </nav>

      <div ref={panesRef} className={cn("flex min-w-0 flex-1 flex-col", !opened && "max-sm:hidden")}>
        <Button variant="ghost" size="compact" className="ms-3 mt-3 self-start sm:hidden" leadingIcon={ChevronLeftIcon} onClick={() => setOpened(false)}>
          Settings
        </Button>
        {list.map((p) => pane(p.id, <Platform plugin={p} accounts={accounts.filter((a) => a.plugin === p.id)} all={accounts} plugins={list} waiting={waiting} update={update} signIn={signIn} apply={apply} />))}
        {pane("add", <AddPlatform plugins={list} accounts={accounts} open={go} signIn={signIn} />)}
        {pane("search", <SearchPane search={search} />)}
        {engines.map((e) => pane(`search:${e.id}`, <EnginePane engine={e} search={search} />))}
        {pane("add-search", <AddPlatform search plugins={engines} accounts={accounts} open={(id) => go(`search:${id}`)} signIn={signIn} />)}
        {pane("connections", <Connections />)}
        {pane("devices", <Devices plugins={plugins} />)}
        {pane("keyboard", <Keyboard />)}
        {pane("storage", <Storage accounts={accounts} plugins={plugins} />)}
        {pane("updates", <Updates />)}
      </div>
    </div>
  );
}

// A pane fills the column; its own header stays put and its content scrolls.
const PANEL = "flex min-h-0 flex-col";

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="flex h-7 items-center px-2 font-medium text-muted-foreground text-xs">{children}</h3>;
}
