import { useEffect, useRef, useState } from "react";
import type { Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";

type Props = { id: string; refresh: number; names: Record<string, string>; tags: Facets["tags"]; onClose(): void };

export function Detail({ id, refresh, names, tags, onClose }: Props) {
  const [b, setB] = useState<RenderedBookmark>();
  const panel = useRef<HTMLElement>(null);

  useEffect(() => void api("GET /api/bookmarks/:id", { id }).then(setB), [refresh]);
  useEffect(() => panel.current!.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const saved = (updated: Bookmark) => setB((prev) => prev && { ...prev, ...updated });
  return (
    <aside className="detail" ref={panel} tabIndex={-1} aria-label="Bookmark">
      <header>
        {b && (
          <>
            <span className="plugin">{names[b.plugin] ?? b.plugin}</span>
            {b.author && <span className="author">{b.author}</span>}
            <a href={b.url} target="_blank" rel="noreferrer">
              Open original
            </a>
          </>
        )}
        <button className="close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </header>
      {b && (
        <>
          <p className="muted">
            Saved <time dateTime={b.savedAt}>{new Date(b.savedAt).toLocaleString()}</time>
            {b.collections.length > 0 && ` · in ${b.collections.join(", ")}`}
          </p>
          <div className="body" dangerouslySetInnerHTML={{ __html: b.html }} />
          <h2>Tags</h2>
          <Tags id={id} tags={b.tags} suggestions={tags.map((t) => t.name).filter((t) => !b.tags.includes(t))} onSaved={saved} />
          <h2>Note</h2>
          <Note id={id} note={b.note ?? ""} />
        </>
      )}
    </aside>
  );
}

type TagsProps = { id: string; tags: string[]; suggestions: string[]; onSaved(b: Bookmark): void };

function Tags({ id, tags, suggestions, onSaved }: TagsProps) {
  const [input, setInput] = useState("");
  const save = (next: string[]) => api("PATCH /api/bookmarks/:id", { id, body: { tags: next } }).then(onSaved);
  const add = () => {
    const added = input.split(",").map((t) => t.trim()).filter(Boolean);
    setInput("");
    if (added.some((t) => !tags.includes(t))) void save([...tags, ...added]);
  };
  return (
    <div className="tags">
      {tags.map((t) => (
        <span key={t} className="tag">
          #{t}
          <button aria-label={`Remove tag ${t}`} onClick={() => save(tags.filter((x) => x !== t))}>
            ×
          </button>
        </span>
      ))}
      <input
        list="tag-suggestions"
        placeholder="Add tag"
        aria-label="Add tag"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== ",") return;
          e.preventDefault();
          add();
        }}
      />
      <datalist id="tag-suggestions">
        {suggestions.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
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
    <textarea
      ref={field}
      className="note"
      aria-label="Note"
      placeholder="Add a note"
      rows={4}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
    />
  );
}
