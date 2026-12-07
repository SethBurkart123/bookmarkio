import { FileTextIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { openPage, pageTitle, usePages } from "./pages.ts";

/** The pages that reference this bookmark, under the note; nothing when none do. */
export function Backlinks({ id }: { id: string }) {
  const all = usePages();
  const [pages, setPages] = useState<PageSummary[]>([]);

  useEffect(() => {
    let current = true;
    api("GET /api/pages", { query: { bookmark: id } }).then((found) => current && setPages(found));
    return () => void (current = false);
  }, [id, all]);

  if (!pages.length) return null;
  return (
    <section className="grid gap-2">
      <h3 className="font-medium text-muted-foreground text-xs">Referenced in</h3>
      <div className="-mx-2 grid">
        {pages.map((p) => (
          <button
            key={p.id}
            type="button"
            className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => openPage(p.id)}
          >
            {p.icon ? <span className="w-4 shrink-0 text-center leading-none">{p.icon}</span> : <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />}
            <span className="truncate">{pageTitle(p)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
