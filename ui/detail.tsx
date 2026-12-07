import { ExternalLinkIcon, NotebookPenIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxValue,
} from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Sheet, SheetPanel, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMediaQuery } from "@/hooks/use-media-query";

type Props = { id: string; refresh: number; names: Record<string, string>; tags: Facets["tags"]; onClose(): void };

export function Detail({ id, refresh, names, tags, onClose }: Props) {
  const [b, setB] = useState<RenderedBookmark>();
  // Beside the timeline when there is room for both, over it otherwise.
  const wide = useMediaQuery("xl");

  useEffect(() => void api("GET /api/bookmarks/:id", { id }).then(setB), [refresh]);

  const saved = (updated: Bookmark) => setB((prev) => prev && { ...prev, ...updated });
  const content = b ? (
    <div className="flex flex-col gap-5">
      <div className="pe-10">
        <BookmarkMeta b={b} plugin={names[b.plugin] ?? b.plugin} />
      </div>
      <div className="plugin-body text-[0.9375rem]" dangerouslySetInnerHTML={{ __html: b.html }} />
      <p className="text-muted-foreground text-xs">
        Saved <time dateTime={b.savedAt}>{new Date(b.savedAt).toLocaleString()}</time>
        {b.collections.length > 0 && ` · in ${b.collections.join(", ")}`}
      </p>
      <div className="grid gap-2 border-t pt-5">
        <Label>Tags</Label>
        <Tags id={id} tags={b.tags} known={tags.map((t) => t.name)} onSaved={saved} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="note">Note</Label>
        <Note id={id} note={b.note ?? ""} />
      </div>
    </div>
  ) : (
    <div className="grid gap-3" aria-busy="true">
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-48" />
      <Skeleton className="h-8" />
    </div>
  );

  if (!wide)
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetPopup className="max-w-2xl">
          <SheetTitle className="sr-only">Bookmark</SheetTitle>
          <SheetPanel>{content}</SheetPanel>
        </SheetPopup>
      </Sheet>
    );
  return <Aside onClose={onClose}>{content}</Aside>;
}

function Aside({ onClose, children }: { onClose(): void; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current!.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Bookmark"
      className="sticky top-20 max-h-[calc(100svh-6.5rem)] w-[min(40rem,45%)] shrink-0 self-start overflow-y-auto rounded-2xl border bg-card p-6 shadow-xs/5 outline-none"
    >
      <Button variant="ghost" size="icon-sm" className="absolute end-4 top-4" aria-label="Close" onClick={onClose}>
        <XIcon />
      </Button>
      {children}
    </aside>
  );
}

/** Platform · author · when, and the way out to the original. */
export function BookmarkMeta({ b, plugin }: { b: RenderedBookmark; plugin: string }) {
  return (
    <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
      <span className="font-medium text-foreground/80">{plugin}</span>
      {b.author && <span className="truncate">· {b.author}</span>}
      <span>·</span>
      <time className="whitespace-nowrap" dateTime={b.savedAt} title={new Date(b.savedAt).toLocaleString()}>
        {ago(b.savedAt)}
      </time>
      {b.note && <NotebookPenIcon className="size-3.5" aria-label="Has a note" />}
      <Button variant="ghost" size="xs" className="ms-auto text-muted-foreground" render={<a href={b.url} target="_blank" rel="noreferrer" />}>
        Open original <ExternalLinkIcon />
      </Button>
    </div>
  );
}

type TagsProps = { id: string; tags: string[]; known: string[]; onSaved(b: Bookmark): void };

/** Pick a known tag from the list, or type a new one (commas split several) and press Enter. */
function Tags({ id, tags, known, onSaved }: TagsProps) {
  const [input, setInput] = useState("");
  const highlighted = useRef<string>(undefined);
  const save = (next: string[]) => api("PATCH /api/bookmarks/:id", { id, body: { tags: next } }).then(onSaved);
  const add = () => {
    const added = input.split(",").map((t) => t.trim()).filter(Boolean);
    setInput("");
    if (added.some((t) => !tags.includes(t))) void save([...new Set([...tags, ...added])]);
  };
  return (
    <Combobox
      multiple
      items={[...new Set([...tags, ...known])]}
      value={tags}
      onValueChange={(next) => void save(next)}
      inputValue={input}
      onInputValueChange={setInput}
      onItemHighlighted={(t) => (highlighted.current = t)}
    >
      <ComboboxChips>
        <ComboboxValue>
          {(value: string[]) => (
            <>
              {value.map((t) => (
                <ComboboxChip key={t} removeProps={{ "aria-label": `Remove tag ${t}` }}>
                  #{t}
                </ComboboxChip>
              ))}
              <ComboboxChipsInput
                aria-label="Add tag"
                placeholder={value.length ? undefined : "Add tag"}
                onKeyDown={(e) => {
                  // Enter on a highlighted suggestion picks it; otherwise it creates what was typed.
                  if (!(e.key === "," || (e.key === "Enter" && highlighted.current === undefined))) return;
                  e.preventDefault();
                  add();
                }}
              />
            </>
          )}
        </ComboboxValue>
      </ComboboxChips>
      <ComboboxPopup>
        <ComboboxEmpty>{input.trim() ? `Press Enter to add “${input.trim()}”` : "No tags yet. Type one and press Enter."}</ComboboxEmpty>
        <ComboboxList>
          {(t: string) => (
            <ComboboxItem key={t} value={t}>
              #{t}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** Saves after a pause, on blur and on close. Live refreshes never overwrite text that is being typed or not yet saved. */
function Note({ id, note }: { id: string; note: string }) {
  const [text, setText] = useState(note);
  const latest = useRef(note);
  const saved = useRef(note);
  const field = useRef<HTMLTextAreaElement>(null);
  latest.current = text;

  const save = () => {
    const previous = saved.current;
    if (latest.current === previous) return;
    saved.current = latest.current;
    // On failure, the text counts as unsaved again so the next pause or blur retries it.
    void api("PATCH /api/bookmarks/:id", { id, body: { note: latest.current } }).catch((e) => {
      saved.current = previous;
      throw e;
    });
  };

  useEffect(() => {
    const timer = setTimeout(save, 800);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => save, []);

  useEffect(() => {
    if (text !== saved.current || document.activeElement === field.current) return;
    saved.current = note;
    setText(note);
  }, [note]);

  return (
    <Textarea
      ref={field}
      id="note"
      placeholder="Add a note"
      rows={4}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
    />
  );
}
