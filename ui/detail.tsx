import { ArrowUpRightIcon, CheckIcon, LinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Bookmark, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Icon, type Plugin, type Reach } from "./feed.tsx";
import { Backlinks } from "./notes/backlinks.tsx";
import { Note } from "./notes/note.tsx";
import { PILL, TagPicker } from "./tags.tsx";
import { Button } from "@/components/ui/button";
import { toastManager } from "@/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type Props = {
  id: string;
  refresh: number;
  tags: Facets["tags"];
  platform(id: string): Plugin;
  /** Focuses the note once this post is showing. */
  reach?: Reach;
  /** The post's latest save from elsewhere (its row's tag picker), shown here too. */
  edit?: Bookmark;
  onReached(): void;
  onClose(): void;
  onSaved(b: Bookmark): void;
};

/** The opened post, with the owner's tags and note. The previous post stays until the next one arrives. */
export function Detail({ id, refresh, tags, platform, reach, edit, onReached, onClose, onSaved }: Props) {
  const [b, setB] = useState<RenderedBookmark | null>(); // null: removed
  const [copied, setCopied] = useState(false);
  const [reloading, setReloading] = useState<string>(); // the id being reloaded, so switching posts doesn't spin the next one
  const shown = b?.id === id;
  const showing = useRef<string | undefined>(id); // the post on screen, cleared when the pane closes
  showing.current = id;
  useEffect(() => () => void (showing.current = undefined), []);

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
    document.getElementById(reach)?.focus();
    onReached();
  }, [reach, shown]);
  useEffect(() => edit && setB((prev) => (prev?.id === edit.id ? { ...prev, ...edit } : prev)), [edit]);

  const close = (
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
  // Through the signed-in account: brings a thread's remaining posts and fresh numbers. A slow platform can take half a minute,
  // so nothing waits on it, and a failure speaks up only while its post is still open.
  const reload = () => {
    const at = b.id;
    setReloading(at);
    void api("POST /api/bookmarks/:id/refresh", { id: at })
      .then(
        (next) => setB((prev) => (prev?.id === next.id ? next : prev)),
        (e: Error) => void (showing.current === at && toastManager.add({ type: "error", title: e.message })),
      )
      .finally(() => setReloading((r) => (r === at ? undefined : r)));
  };
  const site = platform(b.plugin);
  return (
    <>
      <Bar>
        <Icon plugin={site} />
        {b.collections.map((c) => (
          <span key={c} className={cn(PILL, "text-muted-foreground")}>
            {c}
          </span>
        ))}
        <span className="ms-auto flex gap-1">
          {site.canFetch && (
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
                // Sent as a change, so a tag another writer added since this view loaded stays.
                onChange={(next) => {
                  const body = { addTags: next.filter((t) => !b.tags.includes(t)), removeTags: b.tags.filter((t) => !next.includes(t)) };
                  void api("PATCH /api/bookmarks/:id", { id: b.id, body }).then(saved);
                }}
              />
            </Group>
            <Group label="Note">
              <Note id={b.id} note={b.note ?? ""} onSaved={saved} />
            </Group>
            <Backlinks id={b.id} />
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
