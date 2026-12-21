import { FileTextIcon, FolderIcon, Table2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import type { PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { cn } from "../lib/utils.ts";
import { openPage, pageTitle, usePages } from "./pages.ts";

/** The page's emoji, else a quiet file, folder or table glyph; className sizes either. */
export function PageIcon({ page, className }: { page: Pick<PageSummary, "icon" | "kind">; className?: string }) {
  if (page.icon) return <span className={cn("shrink-0 text-center leading-none", className)}>{page.icon}</span>;
  const Glyph = page.kind === "folder" ? FolderIcon : page.kind === "database" ? Table2Icon : FileTextIcon;
  return <Glyph className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

/** The pages that reference this bookmark (or page), refetched on every page change; nothing when none do. */
export function Backlinks({ id, of = "bookmark" }: { id: string; of?: "bookmark" | "page" }) {
  const all = usePages();
  const [pages, setPages] = useState<PageSummary[]>([]);

  useEffect(() => {
    let current = true;
    api("GET /api/pages", { query: of === "page" ? { page: id } : { bookmark: id } }).then((found) => current && setPages(found.filter((p) => p.id !== id)), () => {}); // a fetch cut off by leaving the page is not an error
    return () => void (current = false);
  }, [id, all]);

  if (!pages.length) return null;
  return (
    <section className={cn("grid gap-2", of === "page" && "mt-16")}>
      <h3 className="font-medium text-muted-foreground text-xs">{of === "page" ? "Linked from" : "Referenced in"}</h3>
      <div className="-mx-2 grid">
        {pages.map((p) => (
          <button
            key={p.id}
            type="button"
            className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => openPage(p.id)}
          >
            <PageIcon page={p} className="w-4" />
            <span className="truncate">{pageTitle(p)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
