import { createContext, useEffect, useMemo, useState } from "react";
import type { ColumnFiltersState } from "@tanstack/react-table";
import type { Facets } from "../src/contracts.ts";
import { api } from "./api.ts";
import { ownCollections, type Single } from "./filters.tsx";
import { navigate, useNav } from "./url.ts";
import { useDataTable, type ColumnDef, type DataTableFilterValue, type DataTableInstance } from "@/components/fluid/data-table";

/** The library's filters as a table with no rows: its chips row shows above every view, and the table view's headers open its chips. */
export const FilterBar = createContext<DataTableInstance<unknown> | null>(null);

type Chip = Exclude<DataTableFilterValue, string>;
const SEND_AFTER = 250; // ms after the last change, so typing an author asks once
const scopeOf = (f: Single) => (f.plugin && !f.author ? (f.collection ? `${f.plugin}/${f.collection}` : f.plugin) : undefined);

/** The address's filters as chips: one per field, as many values as it has. */
export function toChips(filters: Single[]): ColumnFiltersState {
  const chips: ColumnFiltersState = [];
  const options = (id: string, valueOf: (f: Single) => string | undefined) => {
    const set = filters.filter(valueOf);
    const not = !!set[0]?.not; // a chip has one word: the first filter's, and the filters that agree with it
    if (set.length) chips.push({ id, value: { kind: "options", op: not ? "is not" : "is", values: set.filter((f) => !!f.not === not).map(valueOf) } });
  };
  options("platform", scopeOf);
  options("tags", (f) => f.tag);
  options("media", (f) => f.media);
  options("status", (f) => f.status);
  const author = filters.find((f) => f.author || f.authorHas);
  if (author) chips.push({ id: "author", value: { kind: "text", op: author.author ? "is" : "contains", query: author.author ?? author.authorHas! } });
  for (const id of ["posted", "saved"] as const) {
    const [from, to] = filters.find((f) => f[id])?.[id]?.split("..") ?? [];
    if (from || to) chips.push({ id, value: { kind: "date", op: from && to ? "between" : from ? "from" : "to", from: from || undefined, to: to || undefined } });
  }
  return chips;
}

const creator = ({ author, plugin, collection, not }: Single): Single => ({ author, ...(plugin && { plugin }), ...(collection && { collection }), ...(not && { not }) });

/** The chips as the address's filters; a chip with no value yet has none. */
export function toFilters(chips: ColumnFiltersState, old: Single[]): Single[] {
  return chips.flatMap(({ id, value }): Single[] => {
    const chip = value as Chip;
    if (chip.kind === "options")
      return chip.values.map((v) => {
        const not = chip.op === "is not" ? { not: true } : {};
        if (id !== "platform") return { [id === "tags" ? "tag" : id]: v, ...not };
        const [plugin, ...collection] = v.split("/"); // plugin ids have no "/"; collection names may
        return { plugin, ...(collection.length && { collection: collection.join("/") }), ...not };
      });
    if (chip.kind === "text" && chip.query)
      // A creator picked in the sidebar names its platform too; that pick stays while the name does.
      // Only the creator and where it was picked: anything else on the same filter (a tag) has its own chip.
      return [chip.op === "contains" ? { authorHas: chip.query } : creator(old.find((f) => f.author === chip.query) ?? { author: chip.query })];
    if (chip.kind === "date" && (chip.from || chip.to)) return [{ [id]: `${chip.from ?? ""}..${chip.to ?? ""}` }];
    return [];
  });
}

const field = (id: string, label: string, filter: NonNullable<ColumnDef<unknown>["meta"]>["filter"]): ColumnDef<unknown> => ({
  id,
  accessorFn: () => "",
  enableColumnFilter: true,
  meta: { label, filter },
});
const suggest = async (q: string) => {
  const found = await api("GET /api/creators", { query: { q } });
  // The same name on two platforms is one suggestion.
  return [...new Map(found.map((c) => [c.author, { value: c.author, image: c.avatar ?? undefined }])).values()];
};

export function useFilterBar(facets?: Facets) {
  const { filters } = useNav();
  const at = JSON.stringify(filters);
  // Chips the address can't hold yet: one with no value, or a change waiting to be sent. They last while the address is
  // the one they were made on (or sent to), so a new pick elsewhere (the sidebar's All posts) clears them.
  const [held, setHeld] = useState<{ at: string; chips: ColumnFiltersState; send?: Single[] }>();
  const columnFilters = held?.at === at ? held.chips : toChips(filters);
  useEffect(() => {
    if (held?.at !== at || !held.send) return;
    const { chips, send } = held;
    const timer = setTimeout(() => {
      setHeld({ at: JSON.stringify(send), chips });
      navigate({ filters: send, post: undefined }, "replace");
    }, SEND_AFTER);
    return () => clearTimeout(timer);
  }, [held, at]);

  const columns = useMemo(() => libraryFilterColumns(facets), [facets]);
  return useDataTable<unknown>({
    data: NONE,
    columns,
    manualFiltering: true,
    state: { columnFilters },
    onColumnFiltersChange: (next) => {
      const chips = typeof next === "function" ? next(columnFilters) : next;
      setHeld({ at, chips, send: toFilters(chips, filters) });
    },
  });
}

/** The library's filter fields, as columns of a table with no rows whose chips set them. */
export function libraryFilterColumns(facets?: Facets) {
  return [
      field("platform", "Platform", {
        type: "options",
        options: (facets?.plugins ?? []).flatMap((p) => [
          { value: p.id, label: p.name },
          ...ownCollections(p).map((c) => ({ value: `${p.id}/${c.name}`, label: `${p.name} › ${c.name}` })),
        ]),
      }),
      field("tags", "Tags", { type: "options", all: true, options: (facets?.tags ?? []).map((t) => t.name) }),
      field("author", "Author", { type: "text", ops: ["is", "contains"], suggest }),
      field("posted", "Posted", "date"),
      field("saved", "Saved", "date"),
      field("media", "Media", { type: "options", ops: ["is"], options: [{ value: "image", label: "Image" }, { value: "video", label: "Video" }] }),
      field("status", "Status", { type: "options", ops: ["is"], options: [{ value: "inbox", label: "Inbox" }, { value: "archive", label: "Archived" }] }),
  ];
}
const NONE: unknown[] = [];
