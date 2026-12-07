import { useEffect, useRef, useState } from "react";
import type { Account, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import type { Filter } from "./feed.tsx";
import { Command, CommandDialog, CommandDialogPopup, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";

export type View = "Library" | "Integrations" | "Storage";
/** `note` is a post's first line, set lighter after its author. */
type Entry = { label: string; note?: string; run(): void };

type Props = {
  facets?: Facets;
  accounts: Account[];
  names: Record<string, string>;
  onView(view: View): void;
  onFilter(filter: Filter): void;
};

/** Tells the timeline to open a post or run a search, since it owns that state. Sent after the view switch has rendered. */
function tellFeed(type: "open-post" | "search", detail: string) {
  setTimeout(() => dispatchEvent(new CustomEvent(`bookmarkest:${type}`, { detail })));
}

/** The ⌘K palette. */
export function Palette({ facets, accounts, names, onView, onFilter }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [posts, setPosts] = useState<RenderedBookmark[]>([]);
  const opener = useRef<HTMLElement>(null);
  const query = q.trim();

  const toggle = (next: boolean) => {
    if (next) opener.current = document.activeElement as HTMLElement | null; // Esc returns focus here
    else setQ("");
    setOpen(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      toggle(!open);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (!query) return setPosts([]);
    let live = true; // keeps the last results on screen until the newest query answers
    api("GET /api/bookmarks", { query: { q: query, limit: 6 } }).then((found) => live && setPosts(found));
    return () => void (live = false);
  }, [query]);

  const ready = accounts.filter((a) => a.enabled && a.status === "idle");
  const go: Entry[] = [
    { label: "All posts", run: () => onFilter({}) },
    ...(facets?.plugins ?? []).flatMap((p) => [
      { label: p.name, run: () => onFilter({ plugin: p.id }) },
      ...p.collections.map((c) => ({ label: `${p.name} ${c.name}`, run: () => onFilter({ plugin: p.id, collection: c.name }) })),
    ]),
    // With nothing typed, only the most used tags; typing reaches all of them.
    ...(facets?.tags ?? []).slice(0, query ? undefined : 8).map((t) => ({ label: `#${t.name}`, run: () => onFilter({ tag: t.name }) })),
    { label: "Integrations", run: () => onView("Integrations") },
    { label: "Storage", run: () => onView("Storage") },
    ...(ready.length ? [{ label: "Sync all", run: () => ready.forEach((a) => api("POST /api/accounts/:id/sync", { id: a.id })) }] : []),
  ];
  const found: Entry[] = query
    ? [
        ...posts.map((b) => ({
          label: b.author ?? names[b.plugin] ?? b.plugin,
          note: (b.title || b.text).split("\n", 1)[0],
          run: () => {
            onView("Library");
            tellFeed("open-post", b.id);
          },
        })),
        {
          label: `Search all for “${query}”`,
          run: () => {
            onFilter({});
            tellFeed("search", query);
          },
        },
      ]
    : [];
  // Posts come ranked from the server, so only the jump list is matched here.
  const items = [...go.filter((e) => e.label.toLowerCase().includes(query.toLowerCase())), ...found];

  return (
    <CommandDialog open={open} onOpenChange={toggle}>
      {/* No open or close animation: the backdrop and position are set in index.css. */}
      <CommandDialogPopup className="max-w-140 transition-none" finalFocus={opener}>
        <Command items={items} mode="none" itemToStringValue={(e) => (e as Entry).label} value={q} onValueChange={setQ}>
          <CommandInput placeholder="Search" aria-label="Search" />
          <CommandEmpty>No matches for “{query}”</CommandEmpty>
          <CommandList>
            {(entry: Entry, i: number) => (
              <CommandItem
                key={i}
                value={entry}
                onClick={() => {
                  entry.run();
                  toggle(false);
                }}
              >
                <span className="min-w-0 flex-1 truncate">
                  {entry.label} {entry.note && <span className="text-muted-foreground">{entry.note}</span>}
                </span>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
