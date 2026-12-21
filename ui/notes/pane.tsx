import { Maximize2Icon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Facets } from "../../src/contracts.ts";
import { Detail } from "../detail.tsx";
import { PageView } from "./page.tsx";
import { openPage } from "./pages.ts";
import { Button } from "@/components/fluid/button";
import { typing } from "../keys.ts";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

type Props = { plugins: { id: string; name: string; loginUrl?: string }[]; tags: Facets["tags"]; refresh: number; children: ReactNode };

/** A page or the graph with a referenced bookmark open beside it (a sheet when narrow); Escape closes it. */
export function Pane({ plugins, tags, refresh, children }: Props) {
  const [post, setPost] = useState<string>();
  const [peek, setPeek] = useState<string>(); // a database's page, open beside it
  const wide = useMediaQuery("(min-width: 1100px)");

  useEffect(() => {
    const open = (e: Event) => (setPeek(undefined), setPost((e as CustomEvent<string>).detail));
    const onPeek = (e: Event) => (setPost(undefined), setPeek((e as CustomEvent<string>).detail));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !typing(e) && (setPost(undefined), setPeek(undefined));
    addEventListener("bookmarkest:open-post", open);
    addEventListener("bookmarkest:peek-page", onPeek);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("bookmarkest:open-post", open);
      removeEventListener("bookmarkest:peek-page", onPeek);
      removeEventListener("keydown", onKey);
    };
  }, []);

  const close = () => (setPost(undefined), setPeek(undefined));
  const detail = peek ? (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className="absolute top-2 right-3 z-10 flex gap-0.5">
        <Button variant="ghost" size="icon-compact" aria-label="Open as page" title="Open as page" onClick={() => (setPeek(undefined), openPage(peek))}>
          <Maximize2Icon />
        </Button>
        <Button variant="ghost" size="icon-compact" aria-label="Close" title="Close" onClick={() => setPeek(undefined)}>
          <XIcon />
        </Button>
      </div>
      <PageView key={peek} id={peek} onGone={() => setPeek(undefined)} />
    </div>
  ) : post && (
    <Detail
      id={post}
      refresh={refresh}
      tags={tags}
      platform={(pid) => plugins.find((p) => p.id === pid) ?? { id: pid, name: pid }}
      onReached={() => {}}
      onClose={close}
      onSaved={() => {}}
    />
  );

  return (
    <div className="flex h-full min-w-0">
      <div className="min-w-0 flex-1">{children}</div>
      {wide && detail && (
        <aside aria-label={peek ? "Page" : "Post"} className={cn("flex shrink-0 flex-col overscroll-contain border-s bg-background [scrollbar-gutter:stable]", peek ? "w-160 overflow-hidden" : "w-130 overflow-y-auto")}>
          {detail}
        </aside>
      )}
      {!wide && (
        <Sheet open={!!(post || peek)} onOpenChange={(open) => !open && close()}>
          <SheetPopup className="max-w-140 max-md:w-full max-md:max-w-none">
            <SheetTitle className="sr-only">{peek ? "Page" : "Post"}</SheetTitle>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-popover">{detail}</div>
          </SheetPopup>
        </Sheet>
      )}
    </div>
  );
}
