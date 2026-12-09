import { Pending } from "./add.tsx";
import { PluginMarkup } from "./plugin-markup";
import { ArchiveIcon, ArrowUpRightIcon, CheckIcon, ChevronsRightIcon, FileSearchIcon, InboxIcon, LinkIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Bookmark, Facets, Moment, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { applyEdit, bulk, type Edit } from "./bulk.tsx";
import { SelectionBar, Transcript } from "./clip.tsx";
import { CollectionPicker } from "./collections.tsx";
import type { Plugin, Reach } from "./feed.tsx";
import { Confirm, SwapIcon } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import { Backlinks } from "./notes/backlinks.tsx";
import { Note } from "./notes/note.tsx";
import { Players } from "./player.tsx";
import { Reader } from "./reader.tsx";
import { useAction, useCaps, type ActionId } from "./shortcuts.ts";
import { PILL, TagPicker } from "./tags.tsx";
import { Button } from "@/components/fluid/button";
import { Tooltip, TooltipGroup } from "@/components/fluid/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { toastManager } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const PDF = { searchable: "Searchable", "no-text": "No text layer", unavailable: "Text unavailable" };

type Props = {
  id: string;
  refresh: number;
  tags: Facets["tags"];
  platform(id: string): Plugin;
  /** Focuses the note once this post is showing. */
  reach?: Reach;
  /** The post's latest save from elsewhere (its row's tag picker), shown here too. */
  edit?: Bookmark;
  /** The sections of its video that matched the search it was opened from. */
  moments?: Moment[];
  onReached(): void;
  onClose(): void;
  onSaved(b: Bookmark): void;
};

/** The opened post, with the owner's tags and note. The previous post stays until the next one arrives. */
export function Detail({ id, refresh, tags, platform, reach, edit, moments, onReached, onClose, onSaved }: Props) {
  const [b, setB] = useState<RenderedBookmark | null>(); // null: removed
  const [copied, setCopied] = useState(false);
  const [reloading, setReloading] = useState<string>(); // the id being reloaded, so switching posts doesn't spin the next one
  const [failed, setFailed] = useState<string>(); // the id whose load failed; the previous post stays meanwhile
  const [attempt, setAttempt] = useState(0);
  // Tag changes the server hasn't answered, in click order. They show over the post's saved tags, so a click lands at once and a failure takes back only itself.
  const [pending, setPending] = useState<{ id: string; edit: Edit }[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [main, setMain] = useState<HTMLDivElement | null>(null);
  const shown = b?.id === id;
  const showing = useRef<string | undefined>(id); // the post on screen, cleared when the pane closes
  showing.current = id;
  useEffect(() => () => void (showing.current = undefined), []);

  useEffect(() => {
    let current = true;
    api("GET /api/bookmarks/:id", { id, query: { view: "detail" } }).then(
      (next) => {
        if (!current) return;
        setB(next);
        setFailed(undefined);
      },
      (e: Error) => {
        if (!current) return;
        if (!e.message.startsWith("Unknown bookmark")) return setFailed(id);
        if (!b) return onClose(); // an address naming a post that is gone: just the list
        setB(null);
      },
    );
    return () => void (current = false);
  }, [id, refresh, attempt]);

  useEffect(() => {
    if (!reach || !shown) return;
    document.getElementById(reach)?.focus();
    onReached();
  }, [reach, shown]);
  useEffect(() => edit && setB((prev) => (prev?.id === edit.id ? { ...prev, ...edit } : prev)), [edit]);

  // Hooks sit above the early returns: copy and loadFull are defined below, and only called once the post has loaded.
  const canLoad = !!b && (platform(b.plugin).canRefreshPublic ? !b.article : !!platform(b.plugin).canFetch);
  useAction("copy", b ? () => void copy() : undefined);
  useAction("reload", canLoad ? () => void loadFull() : undefined);

  const close = (
    <IconButton label="Close" onClick={onClose}>
      <ChevronsRightIcon />
    </IconButton>
  );
  // A spinner where Retry would show while the post loads.
  const retry = failed === id ? (
    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setAttempt((n) => n + 1)}>
      <TriangleAlertIcon />
      Retry
    </Button>
  ) : !shown && <Spinner className="mx-1.5 size-4 self-center text-muted-foreground" />;
  if (b === null)
    return (
      <>
        <Bar>{close}</Bar>
        <p className="p-6 text-muted-foreground text-sm">This post was removed with its account.</p>
      </>
    );
  if (!b)
    return (
      <Bar>
        {close}
        {retry}
      </Bar>
    );

  // A save that lands after switching posts belongs to the previous one.
  const saved = (next: Bookmark) => {
    setB((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
    onSaved(next);
  };
  const shownTags = pending.reduce((post, p) => (p.id === post.id ? applyEdit(post, p.edit) : post), b).tags;
  // Sent one at a time, so the server applies them in click order and each answer is newer than the last.
  const retag = (next: string[]) => {
    const op = { id: b.id, edit: { addTags: next.filter((t) => !shownTags.includes(t)), removeTags: shownTags.filter((t) => !next.includes(t)) } };
    setPending((all) => [...all, op]);
    queue.current = queue.current.then(async () => {
      try {
        saved(await api("PATCH /api/bookmarks/:id", { id: op.id, body: op.edit }));
      } catch (e) {
        toastManager.add({ type: "error", title: (e as Error).message });
      } finally {
        setPending((all) => all.filter((p) => p !== op));
      }
    });
  };
  const change = (e: Edit) => void bulk({ ids: [b.id], ...e }).then(() => saved(applyEdit(b, e)));
  const copy = () =>
    navigator.clipboard.writeText(b.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  // Through the signed-in account: brings a thread's remaining posts (and replies, when asked) and fresh numbers.
  // A slow platform can take half a minute, so nothing waits on it.
  const reload = (replies?: boolean) => {
    const at = b.id;
    setReloading(at);
    return api("POST /api/bookmarks/:id/refresh", { id: at, body: { replies } })
      .then((next) => setB((prev) => (prev?.id === next.id ? next : prev)))
      .finally(() => setReloading((r) => (r === at ? undefined : r)));
  };
  const site = platform(b.plugin);
  const loadFull = () => reload().catch((e: Error) => void (showing.current === b.id && toastManager.add({ type: "error", title: e.message })));
  // A plugin's <button data-action> (see Plugin.render): busy while it loads, replaced with the post when it arrives,
  // the reason beside it when it fails. The plugin's HTML is not React's, so the button is changed in place.
  const act = (e: React.MouseEvent) => {
    const button = (e.target as Element).closest<HTMLButtonElement>("button[data-action]");
    const action = button?.dataset.action;
    if (!button || (action !== "refresh" && action !== "replies")) return;
    if (button.nextElementSibling?.classList.contains("action-failure")) button.nextElementSibling.remove();
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    reload(action === "replies").catch((err: Error & { status?: number }) => {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      const failure = document.createElement("span");
      failure.className = "action-failure";
      failure.setAttribute("role", "alert");
      failure.textContent = err.status === 409 ? `Sign in to ${site.name} to load this` : err.message;
      if (err.status === 409) {
        const signIn = document.createElement("button");
        signIn.textContent = "Sign in";
        signIn.onclick = () => void api("POST /api/accounts/:id/signin", { id: b.accountId });
        failure.append(signIn);
      }
      button.after(failure);
    });
  };
  return (
    <>
      <Bar>
        {close}
        <PlatformIcon plugin={site} />
        {[...new Set(b.memberships?.map((m) => m.collection) ?? b.collections)].filter(Boolean).map((c) => (
          <span key={c} className={cn(PILL, "text-muted-foreground")}>
            {c}
          </span>
        ))}
        <span className="ms-auto flex gap-1">
          <TooltipGroup>
            {retry}
            {canLoad && (
              <IconButton label={b.partial && site.full ? `Load full post: ${site.full.join(", ")}` : "Refresh post"} action="reload" disabled={reloading === b.id} onClick={loadFull}>
                <RefreshCwIcon className={cn(reloading === b.id && "animate-spin")} />
              </IconButton>
            )}
            <IconButton label={b.archived ? "Move to Inbox" : "Archive"} action="archive" onClick={() => change({ archived: !b.archived })}>
              {b.archived ? <InboxIcon /> : <ArchiveIcon />}
            </IconButton>
            <IconButton label="Open original" action="open" render={<a href={b.url} target="_blank" rel="noreferrer" />}>
              <ArrowUpRightIcon />
            </IconButton>
            <IconButton label="Copy link" action="copy" onClick={copy}>
              <SwapIcon from={LinkIcon} to={CheckIcon} copied={copied} />
            </IconButton>
            <Confirm label="Delete" action="delete" question="Delete this post?" description="Its tags and notes go with it." onConfirm={() => bulk({ ids: [b.id], delete: true })} />
          </TooltipGroup>
        </span>
      </Bar>
      <div className="@container">
        <div className="mx-auto grid max-w-240 gap-8 p-6 @4xl:grid-cols-[minmax(0,1fr)_15rem] @4xl:gap-12 @4xl:p-8">
          <div ref={setMain} className="grid min-w-0 content-start gap-6">
            {b.article ? (
              <Reader b={b} article={b.article} refreshing={reloading === b.id} onRefresh={() => void reload().catch((e: Error) => toastManager.add({ type: "error", title: e.message }))} />
            ) : (
              <PluginMarkup data-plugin={b.plugin} ref={setBody} data-view="detail" data-id={b.id} className="plugin-body min-w-0" onClick={act} html={b.html} />
            )}
            {b.loadingFullPost && <Pending />}
            {!!b.transcript?.length && <Transcript b={b} transcript={b.transcript} body={body} onSaved={saved} />}
          </div>
          <Players body={body} moments={moments} transcript={b.transcript} />
          <SelectionBar root={main} b={b} onSaved={saved} />
          {/* The owner's own layer: a properties column beside the post when there is room, under it when not. */}
          <div key={b.id} className="grid content-start gap-6 border-t pt-6 @4xl:border-t-0 @4xl:pt-1">
            <Group label="Tags">
              <TagPicker
                id="tags"
                value={shownTags}
                tags={tags}
                // Sent as a change, so a tag another writer added since this view loaded stays.
                onChange={retag}
              />
            </Group>
            <Group label="Collections">
              <CollectionPicker value={b.customCollections ?? []} onAdd={(id) => change({ addCollection: id })} onRemove={(id) => change({ removeCollection: id })} onMove={(from, to) => change({ removeCollection: from, addCollection: to })} />
            </Group>
            <Group label="Note">
              <Note id={b.id} note={b.note ?? ""} onSaved={saved} />
            </Group>
            <Backlinks id={b.id} />
            {b.pdf && (
              <p className="flex items-center gap-1.5 text-muted-foreground text-xs tabular-nums">
                <FileSearchIcon className="size-3.5" />
                {b.pdf.pages ? `${PDF[b.pdf.status]}, ${b.pdf.pages} ${b.pdf.pages === 1 ? "page" : "pages"}` : PDF[b.pdf.status]}
              </p>
            )}
            <p className="text-muted-foreground text-xs tabular-nums">Saved {day.format(new Date(b.savedAt))}</p>
          </div>
        </div>
      </div>
    </>
  );
}

/** The pane's top bar, as tall as the filter chips row beside it so their hairlines meet in one line. */
function Bar({ children }: { children: ReactNode }) {
  return <header className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-1.5 border-b bg-inherit px-3">{children}</header>;
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="font-medium text-muted-foreground text-xs">{label}</h3>
      {children}
    </section>
  );
}

export function IconButton({ label, action, ...props }: { label: string; action?: ActionId } & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip content={label} shortcut={useCaps(action, true)}>
      <Button variant="ghost" size="icon-compact" className="rounded-full" aria-label={label} {...props} />
    </Tooltip>
  );
}
