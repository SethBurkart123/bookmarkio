import { Popover } from "@base-ui/react/popover";
import { ChevronRightIcon, FileTextIcon, SmilePlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Facets, Page, PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { typing } from "../keys.ts";
import { Detail } from "../detail.tsx";
import { Backlinks } from "./backlinks.tsx";
import { Editor, focusEnd } from "./editor.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";
import { draft, flush, loaded, pending, revision } from "./save.ts";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

type Props = { id: string; plugins: { id: string; name: string; loginUrl?: string }[]; tags: Facets["tags"]; refresh: number };

const EMOJI = "📄 📝 📌 📎 📚 📖 🔖 🗂️ 🗒️ 📅 ✅ ⭐ 💡 🔥 🚀 🎯 🧠 💬 ❤️ 🎨 🎵 🎬 📷 🌱 🌍 🏠 💼 💰 📈 🛠️ ⚙️ 🧪 🔬 🎓 ✏️ 🍳 ✈️ 🏃 🎮 🐛".split(" ");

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
  const summary = pages?.find((p) => p.id === id);
  const seen = useRef<string>(undefined); // the page id once the live list has it, so a late "created" event is not a deletion
  const loads = useRef(0);
  const key = `page:${id}`;

  // fresh: this view has nothing yet, so unsaved edits are laid over the server's copy. Otherwise a copy that
  // started loading before an edit, or arrives while one is unsaved, is dropped: the edits win.
  const load = (fresh: boolean) => {
    const n = ++loads.current;
    const edit = revision(key);
    return api("GET /api/pages/:id", { id }).then(
      (p) => {
        const mine = pending(key);
        if (n !== loads.current || (!fresh && (mine || revision(key) !== edit))) return;
        loaded(key, { title: p.title, markdown: p.markdown });
        setPage({ ...p, ...mine });
        setKnown(p.updatedAt);
        if (fresh || document.activeElement !== titleRef.current) setTitle(mine?.title ?? p.title);
      },
      () => n === loads.current && openPage(),
    );
  };

  useEffect(() => {
    setPage(undefined);
    setKnown("");
    setPost(undefined);
    void load(true);
    // Our own save: what this view has is now that copy, and a newer edit elsewhere that waited on it is taken next.
    const saved = (e: Event) => {
      const { detail } = e as CustomEvent<{ key: string; value: Page }>;
      if (detail.key === key) setKnown(detail.value.updatedAt);
    };
    addEventListener("bookmarkest:saved", saved);
    return () => {
      loads.current++;
      removeEventListener("bookmarkest:saved", saved);
      void flush(key);
    };
  }, [id]);

  // Another window's edit: take it only when nothing here is unsaved and it is newer than what this view has.
  useEffect(() => {
    if (summary) seen.current = id;
    else if (seen.current === id) return openPage(); // deleted elsewhere
    if (!summary || !known || summary.updatedAt <= known || pending(key)) return;
    void load(false);
  }, [summary?.updatedAt, known]);

  const change = (field: "title" | "markdown", value: string) => draft(key, `/api/pages/${encodeURIComponent(id)}`, { [field]: value });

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
            <div
              ref={column}
              className="mx-auto min-h-full max-w-180 px-6 pt-14 pb-32 sm:px-12 sm:pt-16"
              // The empty page below and beside the last block puts the caret at the end, as in Notion.
              onMouseDown={(e) => {
                const last = column.current?.querySelector(".ProseMirror")?.lastElementChild;
                if (e.button || e.target !== e.currentTarget || !last || e.clientY < last.getBoundingClientRect().top) return;
                e.preventDefault();
                focusEnd(column.current);
              }}
            >
              <div className="group/head relative">
                <Popover.Root>
                  <Popover.Trigger
                    className={cn(
                      "rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                      icon
                        ? "mb-2 -ms-1 p-1 text-6xl leading-none"
                        : "absolute bottom-full mb-2 flex h-7 items-center gap-1.5 px-2 -ms-2 text-muted-foreground text-sm opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100",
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
                  maxLength={500}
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
              <Backlinks id={id} of="page" />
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
