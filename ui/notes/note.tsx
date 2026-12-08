import { useEffect, useRef, useState } from "react";
import type { Bookmark } from "../../src/contracts.ts";
import { Editor, focusEnd } from "./editor.tsx";
import { draft, flush, loaded, pending } from "./save.ts";

type Props = { id: string; note: string; onSaved(b: Bookmark): void };

/** The bookmark's note as a small document. Saves after a pause, on blur and on close. Live refreshes never overwrite text that is being typed or not yet saved. */
export const Note = (props: Props) => <BookmarkNote key={props.id} {...props} />;

function BookmarkNote({ id, note, onSaved }: Props) {
  const key = `note:${id}`;
  const [doc, setDoc] = useState(() => ({ text: pending(key)?.note ?? note, loads: 0 })); // loads bumps docKey so the editor reads a newer note
  const shown = useRef(doc.text);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => () => void flush(key), []);
  useEffect(() => {
    const saved = (e: Event) => {
      const { detail } = e as CustomEvent<{ key: string; value: Bookmark }>;
      if (detail.key === key) onSaved(detail.value);
    };
    addEventListener("bookmarkest:saved", saved);
    return () => removeEventListener("bookmarkest:saved", saved);
  }, [onSaved]);

  useEffect(() => {
    if (pending(key) || (note !== shown.current && box.current?.contains(document.activeElement))) return;
    loaded(key, { note });
    if (note === shown.current) return;
    shown.current = note;
    setDoc((d) => ({ text: note, loads: d.loads + 1 }));
  }, [note]);

  const change = (text: string) => {
    shown.current = text;
    draft(key, `/api/bookmarks/${encodeURIComponent(id)}`, { note: text });
  };

  return (
    <div
      ref={box}
      id="note"
      tabIndex={-1}
      aria-label="Note"
      className="min-h-20 cursor-text rounded-lg border border-input bg-background px-3 py-1.5 text-sm shadow-xs/5 outline-none ring-ring/24 transition-shadow focus-within:border-ring focus-within:ring-[3px] dark:bg-input/32"
      // The "n" shortcut and clicks on the padding put the caret at the end of the document.
      onFocus={(e) => e.target === e.currentTarget && focusEnd(box.current)}
      onBlur={(e) => box.current?.contains(e.relatedTarget) || void flush(key)}
    >
      <Editor compact value={doc.text} docKey={`${id}:${doc.loads}`} placeholder="Add a note" onChange={change} />
    </div>
  );
}
