import { ArrowUpRightIcon, CheckIcon, LinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Icon, type Plugin, type Reach } from "./feed.tsx";
import { PILL, TagPicker } from "./tags.tsx";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type Props = {
  id: string;
  refresh: number;
  tags: Facets["tags"];
  platform(id: string): Plugin;
  /** Shown in a sheet, which gets a close button; the reading pane has none. */
  sheet: boolean;
  /** Opens the tag picker or focuses the note once this post is showing. */
  reach?: Reach;
  onReached(): void;
  onClose(): void;
  onSaved(b: Bookmark): void;
};

/** The opened post, with the owner's tags and note. The previous post stays until the next one arrives. */
export function Detail({ id, refresh, tags, platform, sheet, reach, onReached, onClose, onSaved }: Props) {
  const [b, setB] = useState<RenderedBookmark | null>(); // null: removed
  const [copied, setCopied] = useState(false);
  const [reloading, setReloading] = useState<string>(); // the id being reloaded, so switching posts doesn't spin the next one
  const shown = b?.id === id;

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

  useEffect(() => {
    if (!reach || !shown) return;
    const el = document.getElementById(reach);
    reach === "tags" ? el?.click() : el?.focus();
    onReached();
  }, [reach, shown]);

  const close = sheet && (
    <IconButton label="Close" onClick={onClose}>
      <XIcon />
    </IconButton>
  );
  if (b === null)
    return (
      <>
        <Bar>{close}</Bar>
        <p className="p-6 text-muted-foreground text-sm">This post was removed with its account.</p>
      </>
    );
  if (!b) return <Bar>{close}</Bar>;

  // A save that lands after switching posts belongs to the previous one.
  const saved = (next: Bookmark) => {
    setB((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
    onSaved(next);
  };
  const copy = () =>
    navigator.clipboard.writeText(b.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  // Through the signed-in account: brings a thread's remaining posts and fresh numbers. Failures reach the error toast.
  const reload = () => {
    setReloading(b.id);
    void api("POST /api/bookmarks/:id/refresh", { id: b.id })
      .then((next) => setB((prev) => (prev?.id === next.id ? next : prev)))
      .finally(() => setReloading(undefined));
  };
  const site = platform(b.plugin);
  return (
    <>
      <Bar>
        <Icon plugin={site} />
        {b.collections.map((c) => (
          <span key={c} className={cn(PILL, "font-normal text-muted-foreground")}>
            {c}
          </span>
        ))}
        <span className="ms-auto flex gap-1">
          {site.loginUrl && (
            <IconButton label="Load full post" disabled={reloading === b.id} onClick={reload}>
              <RefreshCwIcon className={cn(reloading === b.id && "animate-spin")} />
            </IconButton>
          )}
          <IconButton label="Open original" render={<a href={b.url} target="_blank" rel="noreferrer" />}>
            <ArrowUpRightIcon />
          </IconButton>
          <IconButton label={copied ? "Copied" : "Copy link"} onClick={copy}>
            {copied ? <CheckIcon /> : <LinkIcon />}
          </IconButton>
          {close}
        </span>
      </Bar>
      <div className="@container">
        <div className="mx-auto grid max-w-240 gap-8 p-6 @4xl:grid-cols-[minmax(0,1fr)_15rem] @4xl:gap-12 @4xl:p-8">
          <div data-view="detail" className="plugin-body min-w-0" dangerouslySetInnerHTML={{ __html: b.html }} />
          {/* The owner's own layer: a properties column beside the post when there is room, under it when not. */}
          <div key={b.id} className="grid content-start gap-6 border-t pt-6 @4xl:border-t-0 @4xl:pt-1">
            <Group label="Tags">
              <TagPicker
                id="tags"
                value={b.tags}
                tags={tags}
                onChange={(next) => void api("PATCH /api/bookmarks/:id", { id: b.id, body: { tags: next } }).then(saved)}
              />
            </Group>
            <Group label="Note">
              <Note id={b.id} note={b.note ?? ""} onSaved={saved} />
            </Group>
            <p className="text-muted-foreground text-xs tabular-nums">Saved {day.format(new Date(b.savedAt))}</p>
          </div>
        </div>
      </div>
    </>
  );
}

/** The pane's top bar, as tall as the timeline's search bar so their hairlines meet in one line. */
function Bar({ children }: { children: ReactNode }) {
  return <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-1.5 border-b bg-inherit px-4">{children}</header>;
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="font-medium text-muted-foreground text-xs">{label}</h3>
      {children}
    </section>
  );
}

export function IconButton({ label, ...props }: { label: string } & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="rounded-full text-muted-foreground hover:text-foreground" aria-label={label} {...props} />} />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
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
