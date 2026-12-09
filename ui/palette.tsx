import {
  ArchiveIcon, FileTextIcon, FolderIcon, HardDriveIcon, InboxIcon, LayersIcon, LayoutGridIcon, LayoutListIcon, LibraryIcon, LinkIcon,
  ListFilterIcon, NetworkIcon, NotebookIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, Table2Icon, TagIcon,
} from "lucide-react";
import { useMemo } from "react";
import type { Account, Facets } from "../src/contracts.ts";
import { api } from "./api.ts";
import { useCollections } from "./collections.tsx";
import type { Plugin } from "./feed.tsx";
import { collectionIcon, ownCollections, PlatformIcon, type Single } from "./filters.tsx";
import { ADD } from "./notes/add.tsx";
import { createPage, openPage, pageTitle, usePages } from "./notes/pages.ts";
import { runtime } from "./runtime.ts";
import { navigate } from "./url.ts";
import { openView, useViews } from "./views.tsx";
import { CommandMenu, CommandMenuDialog, CommandMenuEmpty, CommandMenuFooter, CommandMenuInput, CommandMenuList, type CommandMenuItemData } from "@/components/fluid/command-menu";

type Props = {
  facets?: Facets;
  accounts: Account[];
  plugins: Plugin[];
  onAdd(): void;
  onFilters(filters: Single[]): void;
  onSettings(section?: string): void;
};

const VIEWS = [["feed", "Feed", LayoutListIcon], ["table", "Table", Table2Icon], ["grid", "Grid", LayoutGridIcon]] as const;

/** ⌘K: everything the app can do, as rows; the top bar's search stays for finding posts. */
export function Palette({ facets, accounts, plugins, onAdd, onFilters, onSettings }: Props) {
  const collections = useCollections();
  const views = useViews();
  const pages = usePages();

  const items = useMemo(() => {
    const name = (id: string) => plugins.find((p) => p.id === id)?.name ?? id;
    const icon = (id: string) => () => <PlatformIcon plugin={plugins.find((p) => p.id === id) ?? { id, name: id }} />;
    const ready = accounts.filter((a) => a.enabled && a.status === "idle");
    const sync = (list: Account[]) => () => list.forEach((a) => void api("POST /api/accounts/:id/sync", { id: a.id }));
    const section = (id: string, label: string, Icon: CommandMenuItemData["icon"]): CommandMenuItemData => ({ value: `settings:${id}`, group: "Go to", label: `Settings ${label}`, icon: Icon, onSelect: () => onSettings(id) });
    const list: CommandMenuItemData[] = [
      { value: "add:link", group: "Add", label: "Add link", icon: LinkIcon, shortcut: ADD.link, onSelect: onAdd },
      { value: "add:page", group: "Add", label: "Create new page", icon: FileTextIcon, shortcut: ADD.page, onSelect: () => createPage() },
      { value: "add:folder", group: "Add", label: "Create new folder", icon: FolderIcon, shortcut: ADD.folder, onSelect: () => createPage(undefined, "folder") },
      { value: "go:all", group: "Go to", label: "All posts", icon: LayersIcon, onSelect: () => onFilters([]) },
      { value: "go:inbox", group: "Go to", label: "Inbox", icon: InboxIcon, onSelect: () => onFilters([{ status: "inbox" }]) },
      { value: "go:archive", group: "Go to", label: "Archive", icon: ArchiveIcon, onSelect: () => onFilters([{ status: "archive" }]) },
      { value: "go:graph", group: "Go to", label: "Graph", icon: NetworkIcon, onSelect: () => openPage("graph") },
      { value: "go:notes", group: "Go to", label: "Notes", icon: NotebookIcon, onSelect: () => openPage("notes") },
      { value: "go:settings", group: "Go to", label: "Settings", icon: SettingsIcon, onSelect: () => onSettings() },
      // Hosted, Settings is the account alone.
      ...(runtime.hosted
        ? []
        : [
            section("storage", "Storage", HardDriveIcon),
            section("search", "Search", SearchIcon),
            section("add", "Add platform", PlusIcon),
            ...[...new Set(accounts.map((a) => a.plugin))].map((id) => ({ ...section(id, name(id), icon(id)), keywords: ["platform"] })),
          ]),
      ...VIEWS.map(([view, label, icon]): CommandMenuItemData => ({ value: `view:${view}`, group: "View", label, icon, keywords: ["view"], onSelect: () => navigate({ view }) })),
      ...(ready.length ? [{ value: "sync:all", group: "Sync", label: "Sync all", icon: RefreshCwIcon, onSelect: sync(ready) }] : []),
      ...ready.map((a): CommandMenuItemData => ({ value: `sync:${a.id}`, group: "Sync", label: `Sync ${name(a.plugin)}`, icon: RefreshCwIcon, onSelect: sync([a]) })),
      ...(facets?.plugins ?? []).flatMap((p): CommandMenuItemData[] => [
        { value: `plugin:${p.id}`, group: "Platforms", label: p.name, icon: icon(p.id), onSelect: () => onFilters([{ plugin: p.id }]) },
        ...ownCollections(p).map((c) => ({ value: `plugin:${p.id}/${c.name}`, group: "Platforms", label: c.name, description: p.name, icon: collectionIcon(c.name), onSelect: () => onFilters([{ plugin: p.id, collection: c.name }]) })),
      ]),
      ...(facets?.tags ?? []).filter((t) => t.count).map((t): CommandMenuItemData => ({ value: `tag:${t.name}`, group: "Tags", label: t.name, icon: TagIcon, onSelect: () => onFilters([{ tag: t.name }]) })),
      ...collections.map((c): CommandMenuItemData => ({ value: `collection:${c.id}`, group: "Collections", label: c.name, icon: LibraryIcon, onSelect: () => onFilters([{ customCollection: c.id }]) })),
      ...views.map((v): CommandMenuItemData => ({ value: `view:saved:${v.id}`, group: "Smart views", label: v.name, icon: ListFilterIcon, onSelect: () => openView(v) })),
      ...(pages ?? []).map((p): CommandMenuItemData => ({ value: `page:${p.id}`, group: "Notes", label: pageTitle(p), icon: p.kind === "folder" ? FolderIcon : FileTextIcon, onSelect: () => openPage(p.id) })),
    ];
    return list;
  }, [facets, accounts, plugins, collections, views, pages]); // the callbacks hold no state, so a new identity must not reset the highlight

  return (
    <CommandMenuDialog>
      <CommandMenu items={items}>
        <CommandMenuInput />
        <CommandMenuList />
        <CommandMenuEmpty>No results</CommandMenuEmpty>
        <CommandMenuFooter />
      </CommandMenu>
    </CommandMenuDialog>
  );
}
