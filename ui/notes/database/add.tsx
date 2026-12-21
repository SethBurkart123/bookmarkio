import { useEffect, useMemo, useState } from "react";
import type { Database, RenderedBookmark } from "../../../src/contracts.ts";
import { api } from "../../api.ts";
import type { Plugin } from "../../feed.tsx";
import { PlatformIcon } from "../../filters.tsx";
import { CommandMenu, CommandMenuDialog, CommandMenuEmpty, CommandMenuFooter, CommandMenuInput, CommandMenuList, type CommandMenuItemData } from "@/components/fluid/command-menu";

const oneLine = (text = "") => text.replace(/\s+/g, " ").trim();

/** Finds a bookmark in the library and adds it to the database; one already in it says so. */
export function AddBookmark({ open, onOpenChange, db, onAdd }: { open: boolean; onOpenChange(open: boolean): void; db: Database; onAdd(ids: string[]): void }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<RenderedBookmark[]>([]);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  useEffect(() => {
    if (open) void api("GET /api/plugins").then(setPlugins, () => {});
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => void api("GET /api/bookmarks", { query: { q: query.trim() || undefined, limit: 30 } }).then((list) => live && setFound(list), () => {}), 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, open]);
  const items = useMemo(
    () =>
      found.map((b): CommandMenuItemData => {
        const plugin = plugins.find((p) => p.id === b.plugin) ?? { id: b.plugin, name: b.plugin };
        const already = db.items.includes(b.id);
        return {
          value: b.id,
          label: (oneLine(b.title) || oneLine(b.text) || b.url).slice(0, 120),
          description: already ? "Added" : oneLine(b.author) || plugin.name,
          icon: () => <PlatformIcon plugin={plugin} post={b} />,
          action: "Add to database",
          disabled: already,
          onSelect: () => onAdd([b.id]),
        };
      }),
    [found, plugins, db.items],
  );
  return (
    <CommandMenuDialog open={open} onOpenChange={(o) => (onOpenChange(o), o || setQuery(""))} shortcut={null} title="Add a bookmark" description="Search the library for a bookmark to add.">
      <CommandMenu items={items} query={query} onQueryChange={setQuery} filter={() => true}>
        <CommandMenuInput placeholder="Search bookmarks…" />
        <CommandMenuList />
        <CommandMenuEmpty>No bookmarks found</CommandMenuEmpty>
        <CommandMenuFooter />
      </CommandMenu>
    </CommandMenuDialog>
  );
}
