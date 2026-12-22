import { takeClipTime } from "./clip-time";
import { ChevronRightIcon, FilePlusIcon, FileTextIcon, NotebookPenIcon, QuoteIcon, ScissorsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Api, Bookmark, Item } from "../src/contracts.ts";
import { api } from "./api.ts";
import { IconButton } from "./detail.tsx";
import { pageTitle, usePages } from "./notes/pages.ts";
import { flush, pending } from "./notes/save.ts";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownEmpty, DropdownMenu, DropdownSearch, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { toastManager } from "@/components/ui/toast";

type Destination = Api["POST /api/bookmarks/:id/clips"]["in"]["destination"];

/** Appends a quote to the post's note or a page, once that document's own unsaved typing is in: the server appends to what it has. */
export async function clip(b: Pick<Bookmark, "id">, text: string, destination: Destination, onSaved: (b: Bookmark) => void, seconds?: number) {
  const key = destination.kind === "bookmark" ? `note:${b.id}` : destination.kind === "page" ? `page:${destination.id}` : undefined;
  try {
    if (key) await flush(key);
    if (key && pending(key)) throw new Error("That note has unsaved changes. Try again once they're saved.");
    const out = await api("POST /api/bookmarks/:id/clips", { id: b.id, body: { text, seconds, destination } });
    if ("bookmark" in out) onSaved(out.bookmark);
    toastManager.add({ type: "success", title: "page" in out ? `Added to ${pageTitle(out.page)}` : "Added to note" });
  } catch (e) {
    toastManager.add({ type: "error", title: (e as Error).message });
  }
}

/** Over text selected in root: save it to the post's note, or send it to a page. */
export function SelectionBar({ root, b, onSaved }: { root: HTMLElement | null; b: Bookmark; onSaved(b: Bookmark): void }) {
  const [at, setAt] = useState<{ text: string; seconds?: number; x: number; y: number }>();
  const [menu, setMenu] = useState(false);
  const open = useRef(menu); // the menu's search takes the selection; what was selected stays until a note is picked
  open.current = menu;
  useEffect(() => {
    if (!root) return;
    // Shown once the selection settles (pointer or keys up), gone when it collapses; the menu keeps it while typing a search.
    const show = () => {
      const s = getSelection();
      const text = s?.toString().trim();
      if (!s?.rangeCount || !text || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return;
      const r = s.getRangeAt(0).getBoundingClientRect();
      const element = s.getRangeAt(0).startContainer;
      const cue = (element.nodeType === Node.ELEMENT_NODE ? element as Element : element.parentElement)?.closest<HTMLElement>("[data-cue-start]");
      setAt({ text, seconds: cue ? Number(cue.dataset.cueStart) : undefined, x: r.left + r.width / 2, y: r.top });
    };
    const hide = () => !open.current && getSelection()?.isCollapsed && setAt(undefined);
    document.addEventListener("pointerup", show);
    document.addEventListener("keyup", show);
    document.addEventListener("selectionchange", hide);
    addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("pointerup", show);
      document.removeEventListener("keyup", show);
      document.removeEventListener("selectionchange", hide);
      removeEventListener("scroll", hide, true);
    };
  }, [root]);
  if (!at) return null;
  const send = (destination: Destination) => {
    void clip(b, at.text, destination, onSaved, at.seconds);
    getSelection()?.removeAllRanges();
    setAt(undefined);
  };
  return createPortal(
    <div
      role="toolbar"
      aria-label="Selection"
      className="fixed z-50 flex -translate-x-1/2 -translate-y-full gap-0.5 rounded-full border bg-popover p-0.5 shadow-lg"
      style={{ left: at.x, top: at.y - 8 }}
      onPointerDown={(e) => e.target instanceof HTMLButtonElement && e.preventDefault()} // keep the selection
      onPointerUp={(e) => e.stopPropagation()}
    >
      <Button variant="ghost" size="xs" leadingIcon={QuoteIcon} className="rounded-full" onClick={() => send({ kind: "bookmark" })}>
        Save quote
      </Button>
      <DropdownMenu
        open={menu}
        onOpenChange={(next) => {
          setMenu(next);
          if (!next && getSelection()?.isCollapsed) setAt(undefined);
        }}
      >
        <DropdownTrigger render={<Button variant="ghost" size="xs" leadingIcon={NotebookPenIcon} className="rounded-full" />}>Send to Note…</DropdownTrigger>
        <DropdownContent align="start" className="w-64">
          <PagePicker title={b.title || b.url} onPick={send} />
        </DropdownContent>
      </DropdownMenu>
    </div>,
    document.body,
  );
}

export function PagePicker({ title, onPick }: { title: string; onPick(d: Destination): void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = (usePages() ?? []).filter((p) => !p.kind && pageTitle(p).toLowerCase().includes(q)).slice(0, 30);
  return (
    <>
      <DropdownSearch value={query} onValueChange={setQuery} placeholder="Find a note…" />
      <MenuItem index={0} icon={FilePlusIcon} label={query.trim() ? `New note “${query.trim()}”` : "New note"} onSelect={() => onPick({ kind: "new", title: query.trim() || title })} />
      {shown.map((p, i) => (
        <MenuItem key={p.id} index={i + 1} icon={FileTextIcon} label={pageTitle(p)} onSelect={() => onPick({ kind: "page", id: p.id })} />
      ))}
      {!shown.length && q && <DropdownEmpty>No note by that name</DropdownEmpty>}
    </>
  );
}

const clock = (s: number) => {
  const t = Math.floor(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** The spoken words, each line a seek in the post's video and a clip into its note. Selecting text here works as on the post. */
export function Transcript({ b, transcript, body, onSaved }: { b: Bookmark; transcript: NonNullable<Item["transcript"]>; body: HTMLElement | null; onSaved(b: Bookmark): void }) {
  const seek = (start: number, video = body?.querySelector("video")) => {
    if (!video) {
      const url = new URL(b.url);
      url.searchParams.set("t", String(Math.floor(start)));
      return window.open(url, "_blank", "noreferrer");
    }
    video.currentTime = start;
    void video.play().catch(() => {});
  };
  // The line a citation or search result opened the post at: the transcript opens with it in view and marked.
  const [at, setAt] = useState<number>();
  const marked = useRef<HTMLLIElement>(null);
  useEffect(() => marked.current?.scrollIntoView({ block: "center" }), [at]);
  useEffect(() => {
    if (!body || body.dataset.id !== b.id) return;
    const play = () => {
      const seconds = takeClipTime(b.id);
      if (seconds === undefined) return;
      setAt(transcript.findLastIndex((c) => c.start <= seconds));
      seek(seconds);
    };
    play();
    addEventListener("bookmarkest:seek-clip", play);
    return () => removeEventListener("bookmarkest:seek-clip", play);
  }, [b.id, body]);
  return (
    <details className="group rounded-lg border" open={at !== undefined || undefined}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
        {b.meta.autoCaptions ? "Transcript (auto-generated)" : "Transcript"}
      </summary>
      <ol className="grid max-h-120 grid-cols-[auto_1fr_auto] gap-x-2 overflow-y-auto border-t px-1 py-1 text-sm">
        {transcript.map((c, i) => (
          <li key={i} ref={i === at ? marked : undefined} aria-current={i === at || undefined} data-cue-start={c.start} className="group/line col-span-full grid grid-cols-subgrid items-start rounded-md px-2 py-1 hover:bg-muted aria-current:bg-brand/15">
            <button type="button" className="select-none text-left text-muted-foreground tabular-nums hover:text-brand" onClick={() => seek(c.start)}>
              {clock(c.start)}
            </button>
            <span>{c.text}</span>
            <IconButton label="Clip to note" className="-my-1 rounded-full opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => void clip(b, c.text, { kind: "bookmark" }, onSaved, c.start)}>
              <ScissorsIcon />
            </IconButton>
          </li>
        ))}
      </ol>
    </details>
  );
}
