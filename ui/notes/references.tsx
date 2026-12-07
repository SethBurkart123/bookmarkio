import { autoUpdate, computePosition, flip, shift } from "@floating-ui/dom";
import { Node, type Extensions, type Range, type Editor as Tiptap } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { BookmarkXIcon } from "lucide-react";
import { type FC, type MouseEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mediaSrc, type RenderedBookmark } from "../../src/contracts.ts";
import { hideBroken } from "../add.tsx";
import { ago, api } from "../api.ts";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { Icon, type Plugin } from "../feed.tsx";
import { cn } from "../lib/utils.ts";
import { PageIcon } from "./backlinks.tsx";
import { creatorItems, creatorMention } from "./creators.tsx";
import { type MenuItem, menu } from "./menu.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";

// One fetch per bookmark however many references a page has. Only answers are kept: a failure is retried on the next mount.
const bookmarks = new Map<string, Promise<RenderedBookmark | null | "failed">>();
function bookmark(id: string) {
  if (id.length > 512) return Promise.resolve(null);
  let b = bookmarks.get(id);
  if (!b) {
    b = api("GET /api/bookmarks/:id", { id, query: { view: "card" } }).catch((e: Error) => {
      bookmarks.delete(id);
      return e.message.startsWith("Unknown bookmark") ? null : "failed";
    });
    bookmarks.set(id, b);
  }
  return b;
}
// pages.ts re-dispatches the server's bookmark events; a changed or deleted bookmark is fetched again.
addEventListener("bookmarkest:bookmark", (e) => {
  const { type, id } = (e as CustomEvent<{ type: string; id: string }>).detail;
  if (type === "account.deleted") bookmarks.clear();
  else bookmarks.delete(id);
});
let plugins: Promise<Plugin[]> | undefined;
const loadPlugins = () => (plugins ??= api("GET /api/plugins").catch(() => []));
const GLOBE: Plugin = { id: "", name: "" };

/** undefined while loading, null when the bookmark is gone, "failed" when the server could not be asked. */
function useBookmark(id: string) {
  const [state, setState] = useState<{ b: RenderedBookmark; plugin: Plugin } | null | "failed">();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = (e: Event) => {
      const { type, id: changedId } = (e as CustomEvent<{ type: string; id: string }>).detail;
      if (type === "account.deleted" || changedId === id) setVersion((v) => v + 1);
    };
    addEventListener("bookmarkest:bookmark", changed);
    return () => removeEventListener("bookmarkest:bookmark", changed);
  }, [id]);
  useEffect(() => {
    let live = true;
    void Promise.all([bookmark(id), loadPlugins()]).then(([b, list]) => {
      if (live) setState(b && b !== "failed" ? { b, plugin: list.find((p) => p.id === b.plugin) ?? GLOBE } : b);
    });
    return () => void (live = false);
  }, [id, version]);
  return state;
}

const oneLine = (text = "") => text.replace(/\s+/g, " ").trim();
const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;
/** What identifies the post: its title, else its text. */
const postLabel = (b: RenderedBookmark) => oneLine(b.title) || oneLine(b.text) || host(b.url);
const openPost = (id: string) => dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: id }));

// The one card open on the page: opening another closes it.
let openCard: (() => void) | undefined;

type CardProps = { anchor: HTMLElement; html: string; hover(open: boolean): void; close(): void; open(): void };

/** The bookmark's own card next to a chip. It stays while the pointer is on either, scrolls inside itself and never takes focus; any key closes it. */
function HoverCard({ anchor, html, hover, close, open }: CardProps) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = card.current!;
    const place = () =>
      void computePosition(anchor, el, { strategy: "fixed", placement: "bottom-start", middleware: [flip(), shift({ padding: 8 })] }).then(({ x, y }) =>
        Object.assign(el.style, { left: `${x}px`, top: `${y}px` }),
      );
    const stop = autoUpdate(anchor, el, place);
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
        <div data-view="card" className="plugin-body" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>,
    document.body,
  );
}

function Mention({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  const found = ref && ref !== "failed" ? ref : undefined;
  const chip = useRef<HTMLButtonElement>(null);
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
    <NodeViewWrapper as="span" data-ref className="inline-flex max-w-full align-baseline">
      <button
        ref={chip}
        type="button"
        tabIndex={-1}
        className="inline-flex min-w-0 cursor-pointer items-baseline gap-1.5 rounded-sm px-0.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-removed:cursor-default data-removed:text-muted-foreground data-removed:hover:bg-transparent"
        data-removed={!found || undefined}
        onClick={() => found && openPost(found.b.id)}
        onPointerEnter={(e) => e.buttons === 0 && hover(true)} // not while a selection is being dragged
        onPointerLeave={() => hover(false)}
        onFocus={() => hover(true)}
        onBlur={hide}
      >
        {ref === undefined ? (
          <Skeleton className="h-3 w-24 self-center" />
        ) : found ? (
          <>
            <Icon plugin={found.plugin} className="size-[1.1em] self-center rounded-[3px]" />
            {found.b.author && <span className="max-w-[24ch] shrink-0 truncate text-muted-foreground">{oneLine(found.b.author)}</span>}
            <span className="max-w-[48ch] truncate font-medium underline decoration-border underline-offset-4">{postLabel(found.b)}</span>
          </>
        ) : ref ? (
          "Bookmark"
        ) : (
          "Removed bookmark"
        )}
      </button>
      {card && found && chip.current && (
        <HoverCard anchor={chip.current} html={found.b.html} hover={hover} close={hide} open={() => openPost(found.b.id)} />
      )}
    </NodeViewWrapper>
  );
}

const ROW = "flex h-[5.625rem] items-center gap-4";
const THUMB = "h-full w-40 shrink-0 rounded-lg bg-muted object-cover outline outline-border -outline-offset-1";

/** The bookmark from its generic fields alone, so every plugin gets the same row: thumbnail, title, author, then where and when. */
function Compact({ b, plugin }: { b: RenderedBookmark; plugin: Plugin }) {
  const media = b.attachments.find((a) => a.type !== "other");
  // A dead thumbnail leaves the row without one rather than showing a broken image.
  const [dead, setDead] = useState<string>();
  const src = media && mediaSrc(media);
  const thumb = src !== dead && src;
  const date = b.createdAt ?? b.savedAt;
  return (
    <div className={ROW}>
      {thumb &&
        (media.type === "video" ? (
          <video src={thumb} preload="metadata" muted className={THUMB} onError={() => setDead(thumb)} />
        ) : (
          <img src={thumb} alt="" className={THUMB} onError={() => setDead(thumb)} />
        ))}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="line-clamp-2 font-medium leading-5">{postLabel(b)}</span>
        {b.author && <span className="truncate text-muted-foreground text-sm">{oneLine(b.author)}</span>}
        <span className="flex items-center gap-3 text-muted-foreground text-xs">
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon plugin={plugin} className="size-3.5" />
            <span className="truncate">{host(b.url)}</span>
          </span>
          <time dateTime={date} className="shrink-0">
            {ago(date)}
          </time>
        </span>
      </div>
    </div>
  );
}

// A thumbnail video has no controls, so a click on it opens the post.
const INTERACTIVE = "a, button, details, video[controls], audio, input, label";

/** A plugin card clamped like a timeline row, with a fade marking the cut, and its dead images removed. */
function fitCard(el: HTMLDivElement) {
  const clamp = new ResizeObserver(() => el.toggleAttribute("data-clamped", el.scrollHeight > el.clientHeight));
  clamp.observe(el);
  const unhide = hideBroken(el);
  return () => {
    clamp.disconnect();
    unhide();
  };
}

function Embed({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  const found = ref && ref !== "failed" ? ref : undefined;
  const gone = ref !== undefined && !found;
  const compact = node.attrs.view === "compact";
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      className={cn(
        "my-2 cursor-pointer select-none rounded-xl border bg-card transition-colors hover:bg-accent/48",
        gone ? "cursor-default px-4 py-2.5 hover:bg-card" : compact ? "p-3" : "p-4",
      )}
      onClick={(e: MouseEvent) => found && !(e.target as Element).closest(INTERACTIVE) && openPost(found.b.id)}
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
        <div
          ref={fitCard}
          data-view="card"
          className="plugin-body max-h-200 overflow-clip data-clamped:[mask-image:linear-gradient(#000_calc(100%-3rem),transparent)]"
          dangerouslySetInnerHTML={{ __html: found.b.html }}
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

function PageLink({ node }: ReactNodeViewProps) {
  const pages = usePages();
  const page = pages?.find((p) => p.id === node.attrs.id);
  return (
    <NodeViewWrapper data-ref data-drag-handle contentEditable={false} className="my-0.5 select-none">
      <button
        type="button"
        tabIndex={-1}
        className="group/page flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent"
        disabled={!page}
        onClick={() => page && openPage(page.id)}
      >
        <PageIcon page={page ?? {}} className="size-5" />
        {!pages ? (
          <Skeleton className="h-4 w-32" />
        ) : page ? (
          <span className="truncate font-medium underline decoration-border underline-offset-4 group-hover/page:decoration-foreground/40">{pageTitle(page)}</span>
        ) : (
          <span className="text-muted-foreground">Removed page</span>
        )}
      </button>
    </NodeViewWrapper>
  );
}

/** The bookmark chip's sibling for a page inside text: its icon and live title. */
function PageMention({ node }: ReactNodeViewProps) {
  const pages = usePages();
  const page = pages?.find((p) => p.id === node.attrs.id);
  return (
    <NodeViewWrapper as="span" data-ref className="inline-flex max-w-full align-baseline">
      <button
        type="button"
        tabIndex={-1}
        className="inline-flex min-w-0 cursor-pointer items-baseline gap-1.5 rounded-sm px-0.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-removed:cursor-default data-removed:text-muted-foreground data-removed:hover:bg-transparent"
        data-removed={(pages && !page) || undefined}
        onClick={() => page && openPage(page.id)}
      >
        {!pages ? (
          <Skeleton className="h-3 w-24 self-center" />
        ) : page ? (
          <>
            <PageIcon page={page} className="size-[1.1em] self-center" />
            <span className="max-w-[48ch] truncate font-medium underline decoration-border underline-offset-4">{pageTitle(page)}</span>
          </>
        ) : (
          "Removed page"
        )}
      </button>
    </NodeViewWrapper>
  );
}

const encode =(id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);
function decode(id: string) {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** A node written in markdown as `${syntax}<id>]]`, or `${syntax}<id>|compact]]` for a compact view; a block one only when it stands alone on its line. */
function reference(name: string, syntax: string, block: boolean, view: FC<ReactNodeViewProps>, open: (id: string) => void) {
  const attr = `data-${name.toLowerCase()}`;
  const tag = block ? "div" : "span";
  const escaped = syntax.replace(/[![\]]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}([^\\]\\s|]+)(\\|compact)?\\]\\]${block ? "[^\\S\\n]*(?:\\n+|$)" : ""}`);
  const start = block ? new RegExp(`^${escaped}`, "m") : undefined;
  return Node.create({
    name,
    group: block ? "block" : "inline",
    inline: !block,
    atom: true,
    draggable: block,
    addAttributes: () => ({ id: { default: "", parseHTML: (el) => el.getAttribute(attr), renderHTML: (a) => ({ [attr]: a.id }) } }),
    parseHTML: () => [{ tag: `${tag}[${attr}]` }],
    renderHTML: ({ HTMLAttributes }) => [tag, HTMLAttributes],
    addNodeView: () => ReactNodeViewRenderer(view),
    addKeyboardShortcuts: () => ({
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection) || selection.node.type.name !== name) return false;
        open(selection.node.attrs.id);
        return true;
      },
    }),
    markdownTokenizer: {
      name,
      level: block ? "block" : "inline",
      start: (src: string) => (start ? src.search(start) : src.indexOf(syntax)),
      tokenize: (src: string) => {
        const m = pattern.exec(src);
        return m ? { type: name, raw: m[0], id: m[1], view: m[2] && "compact" } : undefined;
      },
    },
    parseMarkdown: (token) => ({ type: name, attrs: { id: decode(token.id), view: token.view } }),
    renderMarkdown: (node) => `${syntax}${encode(node.attrs?.id ?? "")}${node.attrs?.view === "compact" ? "|compact" : ""}]]`,
  });
}

type Ref = { type: "bookmarkMention" | "bookmarkEmbed"; attrs: { id: string } };

/** A card replaces its paragraph when that is empty, else goes in after it; the caret moves to a new line below it, so typing on does not replace it. */
function insertCard(editor: Tiptap, at: number, card: Ref) {
  const $at = editor.state.doc.resolve(at);
  const target = $at.parent.content.size ? $at.after() : { from: $at.before(), to: $at.after() };
  editor.chain().focus().insertContentAt(target, [card, { type: "paragraph" }]).run();
}

// The "@" that pickBookmark typed: a pick made from it goes in as a card.
let cardAt: { editor: Tiptap; pos: number } | undefined;

/** Replaces range with the "@" search; the bookmark picked there goes in as a card. */
export function pickBookmark(editor: Tiptap, range: Range) {
  cardAt = { editor, pos: range.from };
  editor.chain().focus().insertContentAt(range, "@").run();
}

/** Rows for the "@" menu, group "Pages": up to 6 pages (not folders, not the open one) whose title has every word typed; none for an empty query. */
async function pageItems(query: string): Promise<MenuItem[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const open = new URLSearchParams(location.search).get("page");
  const pages = await api("GET /api/pages");
  return pages
    .filter((p) => !p.kind && p.id !== open && words.every((w) => p.title.toLowerCase().includes(w)))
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
  onExit: () => void (cardAt = undefined),
  async items(query) {
    const [rows, list, creators] = await Promise.all([
      api("GET /api/bookmarks", { query: { q: query, limit: 8 } }),
      loadPlugins(),
      creatorItems(query).catch(() => []),
    ]);
    const bookmarkRows: MenuItem[] = rows.map((b) => ({
      key: b.id,
      group: "Bookmarks",
      label: postLabel(b).slice(0, 120),
      icon: <Icon plugin={list.find((p) => p.id === b.plugin) ?? GLOBE} />,
      detail: oneLine(b.author) || host(b.url),
      run(editor, range) {
        const card = cardAt?.editor === editor && cardAt.pos === range.from;
        cardAt = undefined;
        if (!card) return void editor.chain().focus().insertContentAt(range, [{ type: "bookmarkMention", attrs: { id: b.id } }, { type: "text", text: " " }]).run();
        editor.commands.deleteRange(range);
        insertCard(editor, range.from, { type: "bookmarkEmbed", attrs: { id: b.id } });
      },
    }));
    return [...(await pageItems(query)), ...bookmarkRows, ...creators];
  },
});

export const references: Extensions = [
  reference("bookmarkMention", "[[bookmark:", false, Mention, openPost),
  reference("bookmarkEmbed", "![[bookmark:", true, Embed, openPost).extend({
    addAttributes() {
      return { ...this.parent?.(), view: { default: "card", parseHTML: (el) => el.getAttribute("data-view") ?? "card", renderHTML: (a) => ({ "data-view": a.view }) } };
    },
  }),
  reference("pageLink", "[[page:", true, PageLink, openPage),
  reference("pageMention", "[[page:", false, PageMention, openPage),
  creatorMention,
  bookmarkMenu,
];
