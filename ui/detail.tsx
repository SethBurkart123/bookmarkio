import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type Props = {
  id: string;
  refresh: number;
  tags: Facets["tags"];
  /** Shown in a sheet, which gets a close button; the reading pane has none. */
  sheet: boolean;
  onClose(): void;
  onSaved(b: Bookmark): void;
};

/** The opened post, with the owner's tags and note. The previous post stays until the next one arrives. */
export function Detail({ id, refresh, tags, sheet, onClose, onSaved }: Props) {
  const [b, setB] = useState<RenderedBookmark | null>(); // null: removed

  useEffect(() => {
    let current = true;
    api("GET /api/bookmarks/:id", { id }).then(
      (next) => current && setB(next),
      (e: Error) => {
        if (!current) return;
        if (!e.message.startsWith("Unknown bookmark")) throw e;
        setB(null);
      },
    );
    return () => void (current = false);
  }, [id, refresh]);

  if (b === null)
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-muted-foreground text-sm">
        This post was removed with its account.
        <Button variant="outline" className="mt-4" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  if (!b) return null;

  // A save that lands after switching posts belongs to the previous one.
  const saved = (next: Bookmark) => {
    setB((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
    onSaved(next);
  };
  return (
    <>
      {sheet && (
        <Button variant="ghost" size="icon-sm" className="absolute end-3 top-3 z-10" aria-label="Close" onClick={onClose}>
          <XIcon />
        </Button>
      )}
      <div className={cn("mx-auto max-w-150 p-6", sheet && "pt-12")}>
        <div data-view="detail" className="plugin-body" dangerouslySetInnerHTML={{ __html: b.html }} />
        <div className="mt-3 flex items-center justify-between text-muted-foreground text-xs tabular-nums">
          Saved {day.format(new Date(b.savedAt))}
          <Button variant="ghost" size="sm" className="-me-2.5 text-muted-foreground" render={<a href={b.url} target="_blank" rel="noreferrer" />}>
            Open original ↗
          </Button>
        </div>
        <div key={b.id} className="mt-3 grid gap-3 border-t pt-6">
          <Tags id={b.id} tags={b.tags} known={tags.map((t) => t.name)} onSaved={saved} />
          <Note id={b.id} note={b.note ?? ""} onSaved={saved} />
        </div>
      </div>
    </>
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
          {(value: string[]) =>
            value.map((t) => (
              <ComboboxChip key={t} removeProps={{ "aria-label": `Remove tag ${t}` }}>
                {t}
              </ComboboxChip>
            ))
          }
        </ComboboxValue>
        <ComboboxChipsInput
          id="tags"
          aria-label="Tags"
          placeholder={tags.length ? undefined : "Add tag"}
          onKeyDown={(e) => {
            // With the list closed, Base UI's Escape would clear every tag; here it only leaves the field.
            if (e.key === "Escape" && e.currentTarget.getAttribute("aria-expanded") !== "true") return e.preventBaseUIHandler();
            // Enter on a highlighted suggestion picks it; otherwise it creates what was typed.
            if (!(e.key === "," || (e.key === "Enter" && highlighted.current === undefined))) return;
            e.preventDefault();
            add();
          }}
        />
      </ComboboxChips>
      <ComboboxPopup>
        {input.trim() && <ComboboxEmpty>Add “{input.trim()}”</ComboboxEmpty>}
        <ComboboxList>
          {(t: string) => (
            <ComboboxItem key={t} value={t}>
              {t}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** Saves after a pause, on blur and on close. Live refreshes never overwrite text that is being typed or not yet saved. */
function Note({ id, note, onSaved }: { id: string; note: string; onSaved(b: Bookmark): void }) {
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
    void api("PATCH /api/bookmarks/:id", { id, body: { note: latest.current } }).then(onSaved, (e) => {
      saved.current = previous;
      throw e;
    });
  };

  useEffect(() => {
    const timer = setTimeout(save, 600);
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
      aria-label="Note"
      className="[&_textarea]:resize-none"
      placeholder="Add a note"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
    />
  );
}
