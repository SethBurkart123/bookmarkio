import { Popover } from "@base-ui/react/popover";
import { ChevronRightIcon, FileTextIcon, SmilePlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Facets, Page, PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { Detail } from "../detail.tsx";
import { Editor } from "./editor.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

type Props = { id: string; plugins: { id: string; name: string; loginUrl?: string }[]; tags: Facets["tags"]; refresh: number };
type Changes = { title?: string; markdown?: string };

const EMOJI = "📄 📝 📌 📎 📚 📖 🔖 🗂️ 🗒️ 📅 ✅ ⭐ 💡 🔥 🚀 🎯 🧠 💬 ❤️ 🎨 🎵 🎬 📷 🌱 🌍 🏠 💼 💰 📈 🛠️ ⚙️ 🧪 🔬 🎓 ✏️ 🍳 ✈️ 🏃 🎮 🐛".split(" ");
const typing = (el: Element) => el.closest("input, textarea, select, [contenteditable]");

// Unsaved edits per page, outside React so a page left mid-typing still saves after its view is gone.
const pending: Record<string, Changes> = {};
let saves: Promise<unknown> = Promise.resolve();
let saving = 0;

/** Sends a page's pending edits after any save already on its way, so saves never overlap or reorder. */
function flush(id: string) {
  const body = pending[id];
  if (!body) return;
  delete pending[id];
  saving++;
  const request = saves
    .then(() => api("PATCH /api/pages/:id", { id, body }))
    .catch((e) => {
      pending[id] = { ...body, ...pending[id] }; // kept for the next change or flush
      throw e;
    })
    .finally(() => saving--);
  saves = request.catch(() => {}); // the caller surfaces the failure, once
  return request;
}

// Closing the window: what is still pending leaves with keepalive, which outlives the page.
function leave() {
  for (const [id, body] of Object.entries(pending)) {
    delete pending[id];
    void fetch(`/api/pages/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
  }
}
addEventListener("pagehide", leave);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave());

/** A page in the main panel: breadcrumb, icon, title and document, with a referenced bookmark open beside it. */
export function PageView({ id, plugins, tags, refresh }: Props) {
  const pages = usePages();
  const [page, setPage] = useState<Page>();
  const [title, setTitle] = useState("");
  const [known, setKnown] = useState(""); // updatedAt of the copy this view last loaded or saved
  const [post, setPost] = useState<string>();
  const wide = useMediaQuery("(min-width: 1100px)");
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const summary = pages?.find((p) => p.id === id);
  const shown = useRef(id);
  const seen = useRef<string>(undefined); // the page id once the live list has it, so a late "created" event is not a deletion
  shown.current = id;

  const load = (fresh: boolean) =>
    api("GET /api/pages/:id", { id }).then(
      (p) => {
        if (shown.current !== id || pending[id]) return; // typed while it loaded: the edits win
        setPage(p);
        setKnown(p.updatedAt);
        if (fresh || document.activeElement !== titleRef.current) setTitle(p.title);
      },
      () => shown.current === id && openPage(),
    );

  useEffect(() => {
    setPage(undefined);
    setKnown("");
    setPost(undefined);
    void load(true);
    return () => {
      clearTimeout(timer.current);
      void flush(id);
    };
  }, [id]);

  // Another window's edit: take it only when nothing here is unsaved and it is newer than what this view has.
  useEffect(() => {
    if (summary) seen.current = id;
    else if (seen.current === id) return openPage(); // deleted elsewhere
    if (!summary || !known || summary.updatedAt <= known || pending[id] || saving) return;
    void load(false);
  }, [summary?.updatedAt, known]);

  const change = (key: keyof Changes, value: string) => {
    pending[id] = { ...pending[id], [key]: value };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(id)?.then((saved) => shown.current === id && !pending[id] && setKnown(saved.updatedAt)), 500);
  };

  useEffect(() => {
    const open = (e: Event) => setPost((e as CustomEvent<string>).detail);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !typing(e.target as Element) && !(e.target as Element).closest("[role=dialog]") && setPost(undefined);
    addEventListener("bookmarkest:open-post", open);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("bookmarkest:open-post", open);
      removeEventListener("keydown", onKey);
    };
  }, []);

  // The title grows with its text.
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title, page]);

  const setIcon = (icon: string | null) => void api("PATCH /api/pages/:id", { id, body: { icon } }).then((p) => setPage((prev) => (prev?.id === p.id ? { ...prev, icon: p.icon } : prev)));
  const icon = page?.icon;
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
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center border-b px-4">
          <Breadcrumb pages={pages ?? []} id={id} />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {page && (
            <div ref={column} className="mx-auto max-w-180 px-6 pt-16 pb-32 sm:px-12 sm:pt-20">
              <div className="group/head">
                <Popover.Root>
                  <Popover.Trigger
                    className={cn(
                      "rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                      icon
                        ? "mb-2 -ms-1 p-1 text-6xl leading-none"
                        : "mb-2 flex h-7 items-center gap-1.5 px-2 -ms-2 text-muted-foreground text-sm opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100",
                    )}
                    aria-label={icon ? "Change icon" : undefined}
                  >
                    {icon ?? (
                      <>
                        <SmilePlusIcon className="size-4" />
                        Add icon
                      </>
                    )}
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner sideOffset={4} align="start" className="z-50">
                      <Popover.Popup className="w-72 rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg outline-none">
                        <div className="grid grid-cols-8 gap-0.5">
                          {EMOJI.map((e) => (
                            <Popover.Close key={e} className="grid size-8 place-items-center rounded-md text-lg hover:bg-accent focus-visible:bg-accent outline-none" onClick={() => setIcon(e)}>
                              {e}
                            </Popover.Close>
                          ))}
                        </div>
                        {icon && (
                          <Popover.Close className="mt-1 h-8 w-full rounded-md px-2 text-start text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent" onClick={() => setIcon(null)}>
                            Remove
                          </Popover.Close>
                        )}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
                <textarea
                  ref={titleRef}
                  rows={1}
                  autoFocus={!page.title && !page.markdown}
                  value={title}
                  placeholder="Untitled"
                  aria-label="Title"
                  className="block w-full resize-none overflow-hidden bg-transparent font-bold text-[40px] text-foreground leading-[1.15] tracking-tight outline-none placeholder:text-muted-foreground/50"
                  onChange={(e) => {
                    const value = e.target.value.replace(/\n/g, " ");
                    setTitle(value);
                    change("title", value);
                  }}
                  onKeyDown={(e) => {
                    const end = e.currentTarget.selectionStart === title.length;
                    if (e.key !== "Enter" && !(e.key === "ArrowDown" && end)) return;
                    e.preventDefault();
                    column.current?.querySelector<HTMLElement>("[contenteditable]")?.focus();
                  }}
                />
              </div>
              <div className="mt-4">
                <Editor
                  value={page.markdown}
                  docKey={`${page.id}:${page.updatedAt}`}
                  onChange={(md) => change("markdown", md)}
                  pageId={id}
                  placeholder="Write, or press / for commands"
                />
              </div>
            </div>
          )}
        </div>
      </div>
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

/** The page's ancestors and itself; a long chain keeps its first and last two, with an ellipsis between. */
function Breadcrumb({ pages, id }: { pages: PageSummary[]; id: string }) {
  const chain: PageSummary[] = [];
  for (let p = pages.find((x) => x.id === id); p; p = pages.find((x) => x.id === p!.parentId)) chain.unshift(p);
  const shown: (PageSummary | null)[] = chain.length > 3 ? [chain[0]!, null, ...chain.slice(-2)] : chain;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-0.5 text-sm">
      {shown.map((p, i) => (
        <span key={p?.id ?? "…"} className="flex min-w-0 items-center gap-0.5">
          {i > 0 && <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/64" />}
          {p ? (
            <button
              type="button"
              className={cn(
                "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                p.id === id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => openPage(p.id)}
            >
              {p.icon ? <span className="leading-none">{p.icon}</span> : <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />}
              <span className="max-w-48 truncate">{pageTitle(p)}</span>
            </button>
          ) : (
            <span className="px-1.5 text-muted-foreground">…</span>
          )}
        </span>
      ))}
    </nav>
  );
}
