import { useEffect, useState, type ReactNode } from "react";
import type { Facets } from "../../src/contracts.ts";
import { Detail } from "../detail.tsx";
import { typing } from "../keys.ts";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";

type Props = { plugins: { id: string; name: string; loginUrl?: string }[]; tags: Facets["tags"]; refresh: number; children: ReactNode };

/** A page or the graph with a referenced bookmark open beside it (a sheet when narrow); Escape closes it. */
export function Pane({ plugins, tags, refresh, children }: Props) {
  const [post, setPost] = useState<string>();
  const wide = useMediaQuery("(min-width: 1100px)");

  useEffect(() => {
    const open = (e: Event) => setPost((e as CustomEvent<string>).detail);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !typing(e) && setPost(undefined);
    addEventListener("bookmarkest:open-post", open);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("bookmarkest:open-post", open);
      removeEventListener("keydown", onKey);
    };
  }, []);

  const detail = post && (
    <Detail
      id={post}
      refresh={refresh}
      tags={tags}
      platform={(pid) => plugins.find((p) => p.id === pid) ?? { id: pid, name: pid }}
      onReached={() => {}}
      onClose={() => setPost(undefined)}
      onSaved={() => {}}
    />
  );

  return (
    <div className="flex h-full min-w-0">
      <div className="min-w-0 flex-1">{children}</div>
      {wide && detail && (
        <aside aria-label="Post" className="flex w-130 shrink-0 flex-col overflow-y-auto overscroll-contain border-s bg-background [scrollbar-gutter:stable]">
          {detail}
        </aside>
      )}
      {!wide && (
        <Sheet open={!!post} onOpenChange={(open) => !open && setPost(undefined)}>
          <SheetPopup showCloseButton={false} className="max-w-140 max-md:w-full max-md:max-w-none">
            <SheetTitle className="sr-only">Post</SheetTitle>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-popover">{detail}</div>
          </SheetPopup>
        </Sheet>
      )}
    </div>
  );
}
