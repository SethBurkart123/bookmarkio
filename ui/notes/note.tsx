import { useEffect, useRef, useState } from "react";
import type { Bookmark } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { Editor } from "./editor.tsx";

/** The bookmark's note as a small document. Saves after a pause, on blur and on close. Live refreshes never overwrite text that is being typed or not yet saved. */
export function Note({ id, note, onSaved }: { id: string; note: string; onSaved(b: Bookmark): void }) {
  const [text, setText] = useState(note);
  const [loads, setLoads] = useState(0); // bumps docKey so the editor reads a newer note from the server
  const latest = useRef(note);
  const saved = useRef(note);
  const box = useRef<HTMLDivElement>(null);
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
    if (text !== saved.current || note === saved.current || box.current?.contains(document.activeElement)) return;
    saved.current = note;
    setText(note);
    setLoads((n) => n + 1);
  }, [note]);

  return (
    <div
      ref={box}
      id="note"
      tabIndex={-1}
      aria-label="Note"
      className="min-h-20 cursor-text rounded-lg border border-input bg-background px-3 py-1.5 text-sm shadow-xs/5 outline-none ring-ring/24 transition-shadow focus-within:border-ring focus-within:ring-[3px] dark:bg-input/32"
      // The "n" shortcut and clicks on the padding put the caret in the document.
      onFocus={(e) => e.target === e.currentTarget && box.current?.querySelector<HTMLElement>(".ProseMirror")?.focus()}
      onBlur={(e) => box.current?.contains(e.relatedTarget) || save()}
    >
      <Editor compact value={text} docKey={`${id}:${loads}`} placeholder="Add a note" onChange={setText} />
    </div>
  );
}
