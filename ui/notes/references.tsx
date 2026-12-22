import { autoUpdate, computePosition, flip, shift } from "@floating-ui/dom";
import type { Extensions, Range, Editor as Tiptap } from "@tiptap/core";
import { bookmarkEmbed, bookmarkMention, pageLink, pageMention, referenceNode } from "../../src/collab/schema.ts";
import { NodeSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { BookmarkXIcon } from "lucide-react";
import { type FC, type MouseEvent, type PointerEvent, type ReactElement, createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Meta } from "../../plugins/files.ts";
import { type Attachment, type LinkedPage, mediaSrc, type RenderedBookmark } from "../../src/contracts.ts";
import { fileIcon } from "../add.tsx";
import { ago, api } from "../api.ts";
import { card } from "../card.ts";
import { Skeleton } from "../components/ui/skeleton.tsx";
import type { Plugin } from "../feed.tsx";
import { PlatformIcon } from "../filters.tsx";
import { PluginMetrics, PluginView } from "../plugin-view.tsx";
import { cn } from "../lib/utils.ts";
import { PageIcon } from "./backlinks.tsx";
import { creatorItems, creatorMention } from "./creators.tsx";
import { insertRef } from "./display.tsx";
import { type MenuItem, menu } from "./menu.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";
import { offerDisplays, switchDisplay } from "./paste.tsx";

// One fetch per bookmark however many references a page has. Only answers are kept: a failure is retried on the next mount.
const bookmarks = new Map<string, Promise<RenderedBookmark | null | "failed">>();
/** The link (`<token>[/<page>]`) a page was opened by: what it mentions is its owner's, not this person's. */
export const PageLinkContext = createContext("");
/**
 * max: the longest id read, 512 for a reference in text; a database's hand-added bookmark can be as long as its schema allows.
 * link: as PageLinkContext.
 */
export function bookmark(id: string, max = 512, link = "") {
  if (id.length > max) return Promise.resolve(null);
  const key = link ? link + " " + id : id;
  let b = bookmarks.get(key);
  if (!b) {
    const asked = link ? api("GET /api/links/:owner/bookmarks/:id", { owner: link, id }) : api("GET /api/bookmarks/:id", { id, query: { view: "card" } });
    b = asked.catch((e: Error) => {
      bookmarks.delete(key);
      return e.message.startsWith("Unknown bookmark") ? null : "failed";
    });
    bookmarks.set(key, b);
  }
  return b;
}
// pages.ts re-dispatches the server's bookmark events; a changed or deleted bookmark is fetched again.
addEventListener("bookmarkest:bookmark", (e) => {
  const { type, id } = (e as CustomEvent<{ type: string; id: string }>).detail;
  if (type === "account.deleted" || type === "resync") bookmarks.clear();
  else bookmarks.delete(id);
});
let plugins: Promise<Plugin[]> | undefined;
const loadPlugins = () => (plugins ??= api("GET /api/plugins").catch(() => []));
const GLOBE: Plugin = { id: "", name: "" };

/** undefined while loading, null when the bookmark is gone, "failed" when the server could not be asked. */
function useBookmark(id: string) {
  const link = useContext(PageLinkContext);
  const [state, setState] = useState<{ b: RenderedBookmark; plugin: Plugin; open(): void } | null | "failed">();
  const [version, setVersion] = useState(0);
  const here = useRef(id); // the desktop's own name for the post, which a page's document names as every device does
  useEffect(() => {
    const changed = (e: Event) => {
      const { type, id: changedId } = (e as CustomEvent<{ type: string; id: string }>).detail;
      if (changedId === here.current) bookmarks.delete(id);
      if (type === "account.deleted" || type === "resync" || changedId === id || changedId === here.current) setVersion((v) => v + 1);
    };
    addEventListener("bookmarkest:bookmark", changed);
    return () => removeEventListener("bookmarkest:bookmark", changed);
  }, [id]);
  useEffect(() => {
    let live = true;
    void Promise.all([bookmark(id, undefined, link), loadPlugins()]).then(([b, list]) => {
      if (!live) return;
      if (!b || b === "failed") return setState(b);
      here.current = b.id;
      // Someone else's bookmark has no post here to open, only its address: as a clicked link, which the phone app hands to Safari.
      const open = () => (link ? b.url && Object.assign(document.createElement("a"), { href: b.url, target: "_blank", rel: "noreferrer" }).click() : openPost(b.id));
      setState({ b, plugin: list.find((p) => p.id === b.plugin) ?? GLOBE, open });
    });
    return () => void (live = false);
  }, [id, version, link]);
  return state;
}

const oneLine = (text = "") => text.replace(/\s+/g, " ").trim();
const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? ""; // an uploaded file's /media path is no site
/** What identifies the post: its title, else its text. */
const postLabel = (b: RenderedBookmark) => oneLine(b.title) || oneLine(b.text) || host(b.url);
const openPost = (id: string) => dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: id }));

// The one card open on the page: opening another closes it.
let openCard: (() => void) | undefined;

type CardProps = { anchor: HTMLElement; b: RenderedBookmark; hover(open: boolean): void; close(): void; open(): void };

/** The bookmark's own card next to a chip. It stays while the pointer is on either, scrolls inside itself and never takes focus; any key closes it. */
function HoverCard({ anchor, b, hover, close, open }: CardProps) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = card.current!;
    // A mention that wraps anchors on its first line.
    const line = { getBoundingClientRect: () => anchor.getClientRects()[0] ?? anchor.getBoundingClientRect(), contextElement: anchor };
    const place = () =>
      void computePosition(line, el, { strategy: "fixed", placement: "bottom-start", middleware: [flip(), shift({ padding: 8 })] }).then(({ x, y }) =>
        // At least as wide as that line, so the pointer can leave it anywhere along its edge straight into the card.
        Object.assign(el.style, { left: `${x}px`, top: `${y}px`, minWidth: `${line.getBoundingClientRect().width}px` }),
      );
    const stop = autoUpdate(line, el, place);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.stopPropagation(); // this Escape is the card's: the editor keeps its caret and the pane stays
      close();
    };
    openCard?.();
    openCard = close;
    addEventListener("keydown", onKey, true);
    return () => {
      stop();
      if (openCard === close) openCard = undefined;
      removeEventListener("keydown", onKey, true);
    };
  }, [anchor, close]);
  // The transparent padding bridges the gap to the chip on either side.
  return createPortal(
    <div ref={card} data-hover-card className="fixed top-0 left-0 z-50 w-96 py-1.5" onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)}>
      <div
        className="max-h-[min(28rem,45vh)] cursor-pointer overflow-y-auto overscroll-contain rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg/5"
        onClick={(e) => !(e.target as Element).closest(INTERACTIVE) && open()}
      >
        <PluginView bookmark={b} mode="card" />
      </div>
    </div>,
    document.body,
  );
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Icon, muted author, underlined title, capped to stay short in a sentence; the icon keeps the word after it on its line. */
function MentionLabel({ b, plugin }: { b: RenderedBookmark; plugin: Plugin }) {
  const author = clip(oneLine(b.author), 20);
  const title = clip(postLabel(b), 60);
  const word = author ? "" : (title.split(" ")[0] ?? "");
  const underline = "font-medium underline decoration-border underline-offset-4";
  const icon = "mr-1.5 inline-grid size-[1.1em] rounded-[3px] align-[-0.15em]";
  const File = b.plugin === "files" && fileIcon(String(b.meta.type));
  return (
    <>
      <span className="whitespace-nowrap">
        {File ? <File className={cn(icon, "text-muted-foreground")} /> : <PlatformIcon plugin={plugin} post={b} className={icon} />}
        {author ? <span className="text-muted-foreground">{author}</span> : <span className={underline}>{word}</span>}
      </span>
      {author && " "}
      <span className={underline}>{title.slice(word.length)}</span>
    </>
  );
}

function Mention({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  const found = ref && ref !== "failed" ? ref : undefined;
  const chip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [card, setCard] = useState(false);
  // Opens after a short rest; closes after a beat, so the pointer can cross to the card.
  const hover = (open: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCard(open), open ? 250 : 150);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setCard(false);
  };
  return (
    <NodeViewWrapper as="span" data-ref data-bookmark-ref={node.attrs.id}>
      {/* A span, not a button: a button never wraps, and the mention should flow across lines like the sentence around it. */}
      <span
        ref={chip}
        role="button"
        tabIndex={-1}
        className="cursor-pointer rounded-sm px-0.5 transition-colors box-decoration-clone hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-removed:cursor-default data-removed:text-muted-foreground data-removed:hover:bg-transparent"
        data-removed={!found || undefined}
        data-open
        onClick={() => found?.open()}
        onPointerEnter={(e) => e.buttons === 0 && hover(true)} // not while a selection is being dragged
        onPointerLeave={() => hover(false)}
        onFocus={() => hover(true)}
        onBlur={hide}
      >
        {ref === undefined ? (
          <Skeleton className="inline-block h-3 w-24" />
        ) : found ? (
          <MentionLabel {...found} />
        ) : ref ? (
          "Bookmark"
        ) : (
          "Removed bookmark"
        )}
      </span>
      {card && found && chip.current && (
        <HoverCard anchor={chip.current} b={found.b} hover={hover} close={hide} open={found.open} />
      )}
    </NodeViewWrapper>
  );
}

const ROW = "flex h-[5.625rem] items-center gap-4";
// Fits the box whole: a portrait page shows narrower, never cropped.
const THUMB = "max-h-full max-w-40 shrink-0 rounded-lg bg-muted outline outline-border -outline-offset-1";

/** Every plugin gets the same row from its generic fields: thumbnail, title, author, then its own counts line (else the host) and when. */
function Compact({ b, plugin }: { b: RenderedBookmark; plugin: Plugin }) {
  const media = b.attachments.find((a) => a.type !== "other");
  // A dead thumbnail leaves the row without one rather than showing a broken image.
  const [dead, setDead] = useState<string>();
  // A video shows its poster, never the file: a <video> here would draw the browser's own controls over the row.
  const c = card(b);
  const src = c.src ?? (media?.type === "image" ? mediaSrc(media) : undefined);
  const thumb = src !== dead && src;
  const date = b.createdAt ?? b.savedAt;
  // The plugin's own counts line, as the grid's tiles read it.
  const metrics = c.metrics;
  const own = metrics?.some((m) => m.time) || c.metricsHtml?.includes("<time");
  return (
    <div className={ROW}>
      {thumb && <img src={thumb} alt="" className={THUMB} onError={() => setDead(thumb)} />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="line-clamp-2 font-medium leading-5">{postLabel(b)}</span>
        {b.author && <span className="truncate text-muted-foreground text-sm">{oneLine(b.author)}</span>}
        <span className="flex h-5 items-center gap-1.5 text-muted-foreground text-xs">
          <PlatformIcon plugin={plugin} post={b} className="size-3.5" />
          {metrics || c.metricsHtml ? (
            <span data-plugin={b.plugin} data-view="card" className="plugin-body min-w-0 overflow-hidden [&_.metrics]:flex-nowrap! [&_.metrics]:text-xs! [&_.metrics]:leading-5!">
              {metrics ? <PluginMetrics as="span" items={metrics} mode="card" /> : <PluginView bookmark={b} html={c.metricsHtml} mode="card" className="contents" />}
            </span>
          ) : (
            <span className="truncate">{host(b.url)}</span>
          )}
          {/* A counts line that carries its own date keeps it in its place. */}
          {!own && (
            <time dateTime={date} className="ms-2.5 shrink-0">
              {ago(date)}
            </time>
          )}
        </span>
      </div>
    </div>
  );
}

const INTERACTIVE = "a, button, details, video[controls], audio, input, label";

/** A plugin card clamped like a timeline row, with a fade marking the cut (its dead images remove themselves). */
function fitCard(el: HTMLDivElement) {
  const clamp = new ResizeObserver(() => el.toggleAttribute("data-clamped", el.scrollHeight > el.clientHeight));
  clamp.observe(el);
  return () => clamp.disconnect();
}

const MEDIA = "block w-full rounded-lg";

/** An uploaded file itself, bare, for its full view: undefined when it has nothing to show but its tile. */
function fileMedia(b: RenderedBookmark) {
  const [file, preview] = b.attachments as [Attachment?, Attachment?];
  if (!file) return;
  const { name, type, preview: size } = b.meta as Meta;
  const src = mediaSrc(file);
  const poster = preview && mediaSrc(preview);
  if (file.type === "image") return <img src={src} alt="" className={MEDIA} />;
  if (file.type === "video") return <video src={src} poster={poster} controls preload="metadata" className={cn(MEDIA, "bg-muted")} />;
  if (type.startsWith("audio/")) return <audio src={src} controls preload="metadata" className="block w-full" />;
  // Just the pages, no viewer chrome; as tall as the first page at this width, so one page fits and the rest scrolls inside.
  if (type === "application/pdf") return <iframe src={`${src}#toolbar=0`} title={name} className={cn(MEDIA, "bg-muted")} style={{ aspectRatio: size ? `${size[0]} / ${size[1]}` : "8.5 / 11" }} />;
  if (poster) return <img src={poster} alt="" className={MEDIA} />;
  if (b.text) return <div className="line-clamp-8 whitespace-pre-wrap rounded-lg bg-muted px-4 py-3 text-sm">{b.text.slice(0, 1000)}</div>;
}

/** A file in full view: bare in the column, its edge handles resizing it about its centre from 80px to the column's width. */
function Resizable({ node, selected, updateAttributes, open, children }: ReactNodeViewProps & { open(): void; children: ReactElement }) {
  const [width, setWidth] = useState<number>();
  const drag = useRef<{ x: number; w: number; max: number; side: number }>(undefined);
  const grab = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault(); // no text selection, and ProseMirror never sees the press
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = e.currentTarget.closest<HTMLElement>("[data-ref]")!;
    drag.current = { x: e.clientX, w: box.offsetWidth, max: box.parentElement!.clientWidth, side: e.currentTarget.dataset.side === "left" ? -1 : 1 };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (d) setWidth(Math.round(Math.min(d.max, Math.max(80, d.w + 2 * d.side * (e.clientX - d.x)))));
  };
  const drop = () => {
    if (width) updateAttributes({ width });
    drag.current = undefined;
    setWidth(undefined);
  };
  const handle = "absolute inset-y-0 flex w-5 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 group-data-selected:opacity-100 group-data-resizing:opacity-100";
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      data-selected={(selected && width === undefined) || undefined}
      data-resizing={width !== undefined || undefined}
      data-open
      // A picture keeps its own width until resized; everything else spans the column.
      className={cn(
        "group relative mx-auto my-2 max-w-full cursor-pointer select-none rounded-lg data-selected:outline-2 data-selected:outline-ring data-selected:outline-offset-2",
        children.type === "img" ? "w-fit" : "w-full",
      )}
      style={{ width: width ?? node.attrs.width ?? undefined }}
      onClick={(e: MouseEvent) => !(e.target as Element).closest(INTERACTIVE) && open()}
    >
      {children}
      {/* Not direct children: a selected reference's buttons take its fill. */}
      <div className="contents">
        {(["left", "right"] as const).map((side) => (
          <button key={side} type="button" tabIndex={-1} aria-label="Resize" data-side={side}
            className={cn(handle, side === "left" ? "-left-2.5" : "-right-2.5")}
            onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
            <span className="h-12 max-h-1/2 w-1.5 rounded-full bg-white shadow-sm ring-1 ring-black/20" />
          </button>
        ))}
      </div>
    </NodeViewWrapper>
  );
}

function Embed(props: ReactNodeViewProps) {
  const { node } = props;
  const ref = useBookmark(node.attrs.id);
  const found = ref && ref !== "failed" ? ref : undefined;
  const gone = ref !== undefined && !found;
  const compact = node.attrs.view === "compact";
  const media = found?.b.plugin === "files" && !compact ? fileMedia(found.b) : undefined;
  if (media) return <Resizable {...props} open={found!.open}>{media}</Resizable>;
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      className={cn(
        "my-2 cursor-pointer select-none rounded-xl border bg-card transition-colors hover:bg-accent/48",
        gone ? "cursor-default px-4 py-2.5 hover:bg-card" : compact ? "p-3" : "p-4",
      )}
      data-open
      onClick={(e: MouseEvent) => !(e.target as Element).closest(INTERACTIVE) && found?.open()}
    >
      {ref === undefined ? (
        compact ? (
          <div className={ROW}>
            <Skeleton className="h-full w-40 rounded-lg" />
            <div className="flex flex-1 flex-col gap-2.5">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3.5 w-1/4" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        )
      ) : found && compact ? (
        <Compact {...found} />
      ) : found ? (
        <PluginView
          bookmark={found.b}
          ref={fitCard}
          mode="card"
          className="max-h-200 overflow-clip data-clamped:[mask-image:linear-gradient(#000_calc(100%-3rem),transparent)]"
        />
      ) : (
        <span className="flex items-center gap-2 text-muted-foreground text-sm">
          <BookmarkXIcon className="size-4 shrink-0" />
          {ref ? "Bookmark unavailable" : "Removed bookmark"}
        </span>
      )}
    </NodeViewWrapper>
  );
}

/** A page mentioned in this one: undefined while loading, null when it is gone, or closed to whoever the link let in. */
function usePage(id: string) {
  const [token] = useContext(PageLinkContext).split("/");
  const pages = usePages();
  const [linked, setLinked] = useState<LinkedPage["page"] | null>();
  useEffect(() => {
    if (!token) return;
    let live = true;
    api("GET /api/links/:id", { id: `${token}/${id}` }).then(({ page }) => live && setLinked(page), () => live && setLinked(null));
    return () => void (live = false);
  }, [token, id]);
  if (token) return { page: linked, open: () => openPage(`link/${token}/${id}`), gone: "Restricted page" };
  return { page: pages && (pages.find((p) => p.id === id) ?? null), open: () => openPage(id), gone: "Removed page" };
}

function PageLink({ node }: ReactNodeViewProps) {
  const { page, open, gone } = usePage(node.attrs.id);
  return (
    <NodeViewWrapper data-ref data-drag-handle contentEditable={false} className="my-0.5 select-none">
      <button
        type="button"
        tabIndex={-1}
        className="group/page flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent"
        disabled={!page}
        data-open
        onClick={open}
      >
        <PageIcon page={page ?? {}} className="size-5" />
        {page === undefined ? (
          <Skeleton className="h-4 w-32" />
        ) : page ? (
          <span className="truncate font-medium underline decoration-border underline-offset-4 group-hover/page:decoration-foreground/40">{pageTitle(page)}</span>
        ) : (
          <span className="text-muted-foreground">{gone}</span>
        )}
      </button>
    </NodeViewWrapper>
  );
}

/** The bookmark chip's sibling for a page inside text: its icon and live title. */
function PageMention({ node }: ReactNodeViewProps) {
  const { page, open, gone } = usePage(node.attrs.id);
  return (
    <NodeViewWrapper as="span" data-ref className="inline-flex max-w-full align-baseline">
      <button
        type="button"
        tabIndex={-1}
        className="inline-flex min-w-0 cursor-pointer items-baseline gap-1.5 rounded-sm px-0.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-removed:cursor-default data-removed:text-muted-foreground data-removed:hover:bg-transparent"
        data-removed={page === null || undefined}
        data-open
        onClick={() => page && open()}
      >
        {page === undefined ? (
          <Skeleton className="h-3 w-24 self-center" />
        ) : page ? (
          <>
            <PageIcon page={page} className="size-[1.1em] self-center" />
            <span className="max-w-[48ch] truncate font-medium underline decoration-border underline-offset-4">{pageTitle(page)}</span>
          </>
        ) : (
          gone
        )}
      </button>
    </NodeViewWrapper>
  );
}

const encode =(id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);
/** A reference node from the shared schema, shown by view; Enter on a selected one clicks what the view marks data-open. */
function reference(node: ReturnType<typeof referenceNode>, view: FC<ReactNodeViewProps>) {
  return node.extend({
    addNodeView: () => ReactNodeViewRenderer(view),
    addKeyboardShortcuts: () => ({
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection) || selection.node.type.name !== node.name) return false;
        (editor.view.nodeDOM(selection.from) as HTMLElement).querySelector<HTMLElement>("[data-open]")?.click();
        return true;
      },
    }),
  });
}

// The "@" that pickBookmark typed: a pick made from it is shown in its display, one from an "@" the user typed as a mention (0).
let typed: { editor: Tiptap; pos: number; display: number } | undefined;

/** Replaces range with the "@" search; the bookmark picked there is shown in display, an index of DISPLAYS. */
export function pickBookmark(editor: Tiptap, range: Range, display: number) {
  typed = { editor, pos: range.from, display };
  editor.chain().focus().insertContentAt(range, "@").run();
}

/** Rows for the "@" menu, group "Pages": up to 6 pages (not folders, not the open one) whose title has every word typed; none for an empty query. */
async function pageItems(query: string): Promise<MenuItem[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const open = new URLSearchParams(location.search).get("page");
  const pages = await api("GET /api/pages");
  return pages
    .filter((p) => p.kind !== "folder" && p.id !== open && words.every((w) => p.title.toLowerCase().includes(w)))
    .slice(0, 6)
    .map((p) => ({
      key: `page:${p.id}`,
      group: "Pages",
      label: pageTitle(p),
      icon: <PageIcon page={p} />,
      run: (editor, range) => void editor.chain().focus().insertContentAt(range, [{ type: "pageMention", attrs: { id: p.id } }, { type: "text", text: " " }]).run(),
    }));
}

const bookmarkMenu = menu({
  name: "bookmarkMenu",
  char: "@",
  placeholder: "Search bookmarks",
  empty: "No bookmarks found",
  onExit: () => void (typed = undefined),
  async items(query) {
    const [pageRows, rows, list, creators] = await Promise.all([
      pageItems(query),
      api("GET /api/bookmarks", { query: { q: query, limit: 8 } }),
      loadPlugins(),
      creatorItems(query).catch(() => []),
    ]);
    const bookmarkRows: MenuItem[] = rows.map((b) => ({
      key: b.id,
      group: "Bookmarks",
      label: postLabel(b).slice(0, 120),
      icon: <PlatformIcon plugin={list.find((p) => p.id === b.plugin) ?? GLOBE} post={b} />,
      detail: oneLine(b.author) || host(b.url),
      run(editor, range) {
        const chosen = typed?.editor === editor && typed.pos === range.from ? typed.display : undefined;
        // On a line of its own the mention offers its other displays; amid text it stays a mention.
        const base = editor.state.doc;
        const $from = editor.state.doc.resolve(range.from);
        const alone = !$from.parent.textBetween(0, $from.parentOffset).trim() && !$from.parent.textBetween(editor.state.doc.resolve(range.to).parentOffset, $from.parent.content.size).trim();
        insertRef(editor, range, b.id, chosen ?? 0);
        if (chosen === undefined && alone) offerDisplays(editor, base, range, b.id);
        typed = undefined;
      },
    }));
    return [...pageRows, ...bookmarkRows, ...creators];
  },
});

/** The editor's views of the reference nodes in the shared schema; it passes these to schemaExtensions. */
export const referenceViews: Extensions = [
  reference(bookmarkMention, Mention),
  reference(bookmarkEmbed, Embed),
  reference(pageLink, PageLink),
  reference(pageMention, PageMention),
  creatorMention,
];
/** The "@" and "[[" menus and the display switcher, which add no node. */
export const referenceTools: Extensions = [bookmarkMenu, switchDisplay];
