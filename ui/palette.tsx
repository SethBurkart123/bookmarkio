import {
  ArchiveIcon, ArrowUpRightIcon, FileTextIcon, FolderIcon, HardDriveIcon, InboxIcon, KeyboardIcon, LayersIcon, LayoutGridIcon, LayoutListIcon, LibraryIcon, LinkIcon,
  ListFilterIcon, NetworkIcon, NotebookIcon, NotebookPenIcon, PanelLeftIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, Table2Icon, TagIcon, Trash2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { Account, Facets } from "../src/contracts.ts";
import { link } from "./add.tsx";
import { api } from "./api.ts";
import { useCollections } from "./collections.tsx";
import type { Plugin } from "./feed.tsx";
import { collectionIcon, ownCollections, PlatformIcon, type Single } from "./filters.tsx";
import { createPage, openPage, pageTitle, usePages } from "./notes/pages.ts";
import { runtime } from "./runtime.ts";
import { ACTIONS, combo, run, useAvailable, useBinding, useBindings, type ActionId } from "./shortcuts.ts";
import { navigate } from "./url.ts";
import { openView, useViews } from "./views.tsx";
import { CommandMenu, CommandMenuDialog, CommandMenuEmpty, CommandMenuFooter, CommandMenuInput, CommandMenuList, type CommandMenuItemData } from "@/components/fluid/command-menu";

type Props = {
  facets?: Facets;
  accounts: Account[];
  plugins: Plugin[];
  onAdd(url?: string): void;
  onFilters(filters: Single[]): void;
  onSettings(section?: string): void;
};

const VIEWS = [["feed", "feed", LayoutListIcon], ["table", "table", Table2Icon], ["grid", "grid", LayoutGridIcon]] as const;
// Actions on the posts at hand and on the window: a row appears only while something answers its key.
const DOES: [ActionId, CommandMenuItemData["icon"]][] = [
  ["archive", ArchiveIcon], ["delete", Trash2Icon], ["tag", TagIcon], ["collection", LibraryIcon], ["note", NotebookPenIcon],
  ["copy", LinkIcon], ["open", ArrowUpRightIcon], ["reload", RefreshCwIcon], ["view", LayoutListIcon], ["sidebar", PanelLeftIcon],
];

/** ⌘K: everything the app can do, as rows; the top bar's search stays for finding posts. */
export function Palette({ facets, accounts, plugins, onAdd, onFilters, onSettings }: Props) {
  const collections = useCollections();
  const views = useViews();
  const pages = usePages();
  const bindings = useBindings();
  const available = useAvailable();
  const [query, setQuery] = useState("");

  const items = useMemo(() => {
    const name = (id: string) => plugins.find((p) => p.id === id)?.name ?? id;
    const icon = (id: string) => () => <PlatformIcon plugin={plugins.find((p) => p.id === id) ?? { id, name: id }} />;
    const ready = accounts.filter((a) => a.enabled && a.status === "idle");
    const sync = (list: Account[]) => () => list.forEach((a) => void api("POST /api/accounts/:id/sync", { id: a.id }));
    const section = (id: string, label: string, Icon: CommandMenuItemData["icon"], shortcut?: string): CommandMenuItemData => ({ value: `settings:${id}`, group: "Go to", label: `Open Settings ${label}`, icon: Icon, shortcut, onSelect: () => onSettings(id) });
    const list: CommandMenuItemData[] = [
      { value: "add:link", group: "Add", label: "Add link", icon: LinkIcon, shortcut: combo("add-link"), onSelect: onAdd },
      { value: "add:page", group: "Add", label: "Create new page", icon: FileTextIcon, shortcut: combo("add-page"), onSelect: () => createPage() },
      { value: "add:folder", group: "Add", label: "Create new folder", icon: FolderIcon, shortcut: combo("add-folder"), onSelect: () => createPage(undefined, "folder") },
      ...DOES.filter(([id]) => available.has(id)).map(([id, icon]): CommandMenuItemData => ({ value: `do:${id}`, group: "Do", label: ACTIONS.find((a) => a.id === id)!.label, icon, shortcut: combo(id), onSelect: () => run(id) })),
      { value: "go:all", group: "Go to", label: "Go to All posts", icon: LayersIcon, onSelect: () => onFilters([]) },
      { value: "go:inbox", group: "Go to", label: "Go to Inbox", icon: InboxIcon, onSelect: () => onFilters([{ status: "inbox" }]) },
      { value: "go:archive", group: "Go to", label: "Go to Archive", icon: ArchiveIcon, onSelect: () => onFilters([{ status: "archive" }]) },
      { value: "go:graph", group: "Go to", label: "Go to Graph", icon: NetworkIcon, onSelect: () => openPage("graph") },
      { value: "go:notes", group: "Go to", label: "Go to Notes", icon: NotebookIcon, onSelect: () => openPage("notes") },
      { value: "go:settings", group: "Go to", label: "Open Settings", icon: SettingsIcon, shortcut: combo("settings"), onSelect: () => onSettings() },
      // Hosted, Settings is the account alone.
      ...(runtime.hosted
        ? []
        : [
            section("keyboard", "Keyboard", KeyboardIcon, combo("keys")),
            section("storage", "Storage", HardDriveIcon),
            section("search", "Search", SearchIcon),
            section("add", "Add platform", PlusIcon),
            ...[...new Set(accounts.map((a) => a.plugin))].map((id) => ({ ...section(id, name(id), icon(id)), keywords: ["platform"] })),
          ]),
      ...VIEWS.map(([view, name, icon]): CommandMenuItemData => ({ value: `view:${view}`, group: "View", label: `Switch to ${name} view`, icon, onSelect: () => navigate({ view }) })),
      ...(ready.length ? [{ value: "sync:all", group: "Sync", label: "Sync all platforms", icon: RefreshCwIcon, onSelect: sync(ready) }] : []),
      ...ready.map((a): CommandMenuItemData => ({ value: `sync:${a.id}`, group: "Sync", label: `Sync ${name(a.plugin)}`, icon: RefreshCwIcon, onSelect: sync([a]) })),
      ...(facets?.plugins ?? []).flatMap((p): CommandMenuItemData[] => [
        { value: `plugin:${p.id}`, group: "Platforms", label: `Filter by ${p.name}`, icon: icon(p.id), onSelect: () => onFilters([{ plugin: p.id }]) },
        ...ownCollections(p).map((c) => ({ value: `plugin:${p.id}/${c.name}`, group: "Platforms", label: `Filter by ${c.name}`, description: p.name, icon: collectionIcon(c.name), onSelect: () => onFilters([{ plugin: p.id, collection: c.name }]) })),
      ]),
      ...(facets?.tags ?? []).filter((t) => t.count).map((t): CommandMenuItemData => ({ value: `tag:${t.name}`, group: "Tags", label: `Filter by tag ${t.name}`, icon: TagIcon, onSelect: () => onFilters([{ tag: t.name }]) })),
      ...collections.map((c): CommandMenuItemData => ({ value: `collection:${c.id}`, group: "Collections", label: `Filter by ${c.name}`, icon: LibraryIcon, onSelect: () => onFilters([{ customCollection: c.id }]) })),
      ...views.map((v): CommandMenuItemData => ({ value: `view:saved:${v.id}`, group: "Smart views", label: `Open smart view ${v.name}`, icon: ListFilterIcon, onSelect: () => openView(v) })),
      ...(pages ?? []).map((p): CommandMenuItemData => ({ value: `page:${p.id}`, group: "Notes", label: `Open ${p.kind === "folder" ? "folder" : "page"} ${pageTitle(p)}`, icon: p.kind === "folder" ? FolderIcon : FileTextIcon, onSelect: () => openPage(p.id) })),
    ];
    return list;
  }, [facets, accounts, plugins, collections, views, pages, bindings, available]); // the callbacks hold no state, so a new identity must not reset the highlight

  // A link typed or pasted offers to be added, whatever else matches.
  const url = link(query.trim());
  const rows = useMemo(() => (url ? [{ value: "add:url", group: "Add", label: "Add link", description: url, icon: LinkIcon, keywords: [url], onSelect: () => onAdd(url) }, ...items] : items), [items, url]);

  return (
    <CommandMenuDialog shortcut={useBinding("palette") || null} onOpenChange={(open) => open || setQuery("")}>
      <CommandMenu items={rows} query={query} onQueryChange={setQuery}>
        <CommandMenuInput />
        <CommandMenuList />
        <CommandMenuEmpty>No results</CommandMenuEmpty>
        <CommandMenuFooter />
      </CommandMenu>
    </CommandMenuDialog>
  );
}
