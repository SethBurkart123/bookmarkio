import { ArrowUpDownIcon, XIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import type { Sort } from "./feed.tsx";
import { librarySort, navigate, useNav } from "./url.ts";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownEmpty, DropdownMenu, DropdownSearch, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Tooltip } from "@/components/fluid/tooltip";
import { useShape } from "@/lib/shape-context";
import { useSize } from "@/lib/size-context";
import { cn } from "@/lib/utils";

const RELEVANCE = { label: "Relevance" } as const;
const SORTS = [
  { label: "Newest saved", sort: "saved", dir: "desc" },
  { label: "Oldest saved", sort: "saved", dir: "asc" },
  { label: "Newest posted", sort: "posted", dir: "desc" },
  { label: "Oldest posted", sort: "posted", dir: "asc" },
  { label: "Title A–Z", sort: "title", dir: "asc" },
  { label: "Title Z–A", sort: "title", dir: "desc" },
  { label: "Author A–Z", sort: "author", dir: "asc" },
  { label: "Author Z–A", sort: "author", dir: "desc" },
] as const;
type Option = Sort & { label: string };

// A missing dir is newest first, as the server and the table read it.
const same = (a: Sort, b: Sort) => a.sort === b.sort && (a.dir ?? "desc") === (b.dir ?? "desc");

/** The library's order: the options, the one in force, and whether it is the default (newest saved, or best match in a search). */
export function useSort() {
  const nav = useNav();
  const fallback = librarySort({ ...nav, sort: {} });
  const order = librarySort(nav);
  const options: readonly Option[] = nav.q ? [RELEVANCE, ...SORTS] : SORTS;
  const pick = ({ sort, dir }: Sort) => navigate({ sort: same({ sort, dir }, fallback) ? {} : { sort, dir } }, "replace");
  return { options, current: options.find((o) => same(o, order)), custom: !same(order, fallback), pick, reset: () => pick(fallback) };
}

/** A searchable menu of the orders, opened by `trigger`. */
function SortMenu({ trigger, tip }: { trigger: ReactElement; tip?: string }) {
  const { options, current, pick } = useSort();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()));
  const checked = matches.findIndex((o) => o === current);
  const menu = (
    <DropdownMenu
      size="compact"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <DropdownTrigger render={trigger} />
      <DropdownContent align="end" className="w-48" checkedIndex={checked < 0 ? undefined : checked}>
        <DropdownSearch value={query} onValueChange={setQuery} placeholder="Sort by…" />
        {matches.map((o, i) => (
          <MenuItem key={o.label} index={i} label={o.label} checked={o === current} onSelect={() => pick(o)} />
        ))}
        {matches.length === 0 && <DropdownEmpty>No sorts match</DropdownEmpty>}
      </DropdownContent>
    </DropdownMenu>
  );
  // The tooltip's trigger is a wrapper, so the button stays the menu's, as the Filter button's does.
  return tip ? (
    <Tooltip content={tip} forceOpen={open ? false : undefined}>
      <span className="inline-flex">{menu}</span>
    </Tooltip>
  ) : (
    menu
  );
}

/** The top bar's Sort button, beside Filter. */
export function SortButton() {
  return (
    <SortMenu
      tip="Sort"
      trigger={
        <Button variant="ghost" size="icon-compact" aria-label="Sort by">
          <ArrowUpDownIcon />
        </Button>
      }
    />
  );
}

/** "Sort Oldest saved ×" in the chips row, shaped as a filter chip: the value reopens the menu, × goes back to the default. */
export function SortChip() {
  const { current, reset } = useSort();
  const size = useSize("compact");
  const shape = useShape();
  const part = "inline-flex h-full cursor-pointer items-center rounded-[5px] outline-none hover:bg-active aria-expanded:bg-active focus-visible:ring-1 focus-visible:ring-[color:var(--focus-ring,#6B97FF)]";
  return (
    <span className={cn("inline-flex items-center border border-border p-0.5 text-muted-foreground", size.control, size.text, shape.input)}>
      <span className="whitespace-nowrap pl-1.5 text-foreground">Sort</span>
      <SortMenu trigger={<button type="button" aria-label={`Sort by ${current?.label}`} className={cn(part, "whitespace-nowrap px-1")}>{current?.label}</button>} />
      <Tooltip content="Remove sort">
        <button type="button" aria-label="Remove sort" onClick={reset} className={cn(part, "w-6 justify-center hover:text-foreground")}>
          <XIcon size={size.icon} strokeWidth={1.5} />
        </button>
      </Tooltip>
    </span>
  );
}
