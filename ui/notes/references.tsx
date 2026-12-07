import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { Extension, Node, type Extensions, type Range, type Editor as Tiptap } from "@tiptap/core";
import { NodeSelection, Plugin as ProseMirrorPlugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { FileTextIcon } from "lucide-react";
import { type FC, type MouseEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RenderedBookmark } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { Icon, type Plugin } from "../feed.tsx";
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

/** The bookmark's own card next to a chip; it never takes focus and any key or scroll closes it. */
function HoverCard({ anchor, html, close }: { anchor: HTMLElement; html: string; close(): void }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = card.current!;
    const place = () =>
      void computePosition(anchor, el, { strategy: "fixed", placement: "bottom-start", middleware: [offset(6), flip(), shift({ padding: 8 })] }).then(({ x, y }) =>
        Object.assign(el.style, { left: `${x}px`, top: `${y}px` }),
      );
    const stop = autoUpdate(anchor, el, place);
    addEventListener("keydown", close, true);
    addEventListener("scroll", close, true);
    return () => {
      stop();
      removeEventListener("keydown", close, true);
      removeEventListener("scroll", close, true);
    };
  }, [anchor, close]);
  return createPortal(
    <div ref={card} className="pointer-events-none fixed top-0 left-0 z-50 max-h-80 w-96 overflow-clip rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg/5">
      <div data-view="card" className="plugin-body" dangerouslySetInnerHTML={{ __html: html }} />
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
  const show = () => void (timer.current = setTimeout(() => setCard(true), 250));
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
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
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
      {card && found && chip.current && <HoverCard anchor={chip.current} html={found.b.html} close={hide} />}
    </NodeViewWrapper>
  );
}

const INTERACTIVE = "a, button, details, video, audio, input, label";

function Embed({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  const found = ref && ref !== "failed" ? ref : undefined;
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      className="my-2 cursor-pointer select-none rounded-xl border bg-card p-4 transition-colors hover:bg-accent/48 data-removed:cursor-default data-removed:px-4 data-removed:py-2.5 data-removed:hover:bg-card"
      data-removed={!found || undefined}
      onClick={(e: MouseEvent) => found && !(e.target as Element).closest(INTERACTIVE) && openPost(found.b.id)}
    >
      {ref === undefined ? (
        <Skeleton className="h-16" />
      ) : found ? (
        // Clamped like a timeline row, so a long post stays a card.
        <div data-view="card" className="plugin-body max-h-200 overflow-clip" dangerouslySetInnerHTML={{ __html: found.b.html }} />
      ) : (
        <span className="text-muted-foreground text-sm">{ref ? "Bookmark unavailable" : "Removed bookmark"}</span>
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
        {page?.icon ? <span className="w-5 text-center leading-none">{page.icon}</span> : <FileTextIcon className="size-5 shrink-0 text-muted-foreground" />}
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

const encode = (id: string) => id.replace(/[\s\]%]/g, encodeURIComponent);
function decode(id: string) {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** A node written in markdown as `${syntax}<id>]]`; a block one only when it stands alone on its line. */
function reference(name: string, syntax: string, block: boolean, view: FC<ReactNodeViewProps>, open: (id: string) => void) {
  const attr = `data-${name.toLowerCase()}`;
  const tag = block ? "div" : "span";
  const escaped = syntax.replace(/[![\]]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}([^\\]\\s]+)\\]\\]${block ? "[^\\S\\n]*(?:\\n+|$)" : ""}`);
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
        return m ? { type: name, raw: m[0], id: m[1] } : undefined;
      },
    },
    parseMarkdown: (token) => ({ type: name, attrs: { id: decode(token.id) } }),
    renderMarkdown: (node) => `${syntax}${encode(node.attrs?.id ?? "")}]]`,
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
    return [...bookmarkRows, ...creators];
  },
});

// A pasted link that is already saved becomes a reference once the lookup answers; the paste itself never waits.
const savedLinkPaste = Extension.create({
  name: "savedLinkPaste",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new ProseMirrorPlugin({
        props: {
          handlePaste(view, event) {
            const url = event.clipboardData?.getData("text/plain").trim() ?? "";
            if (!/^https?:\/\/\S+$/.test(url)) return false;
            // Where the pasted text starts, followed through every edit made while the lookup runs.
            let from = view.state.selection.from;
            const track = ({ transaction }: { transaction: Transaction }) => void (from = transaction.mapping.map(from, -1));
            editor.on("transaction", track);
            void api("GET /api/bookmarks", { query: { url, limit: 1 } })
              .then(([b]) => {
                const { doc, schema, selection, tr } = editor.state;
                const to = from + url.length;
                if (b?.url !== url || editor.isDestroyed || to > doc.content.size || doc.textBetween(from, to) !== url) return;
                const $from = doc.resolve(from);
                if ($from.parent.textContent !== url) tr.replaceWith(from, to, schema.nodes.bookmarkMention!.create({ id: b.id }));
                else {
                  // Alone on its line it becomes a card; a caret still on that line moves to a new one below, so typing on does not replace it.
                  const card = schema.nodes.bookmarkEmbed!.create({ id: b.id });
                  const here = selection.from >= $from.before() && selection.to <= $from.after();
                  tr.replaceWith($from.before(), $from.after(), here ? [card, schema.nodes.paragraph!.create()] : card);
                  if (here) tr.setSelection(TextSelection.create(tr.doc, $from.before() + card.nodeSize + 1));
                }
                editor.view.dispatch(tr);
              })
              .catch(() => {})
              .finally(() => editor.off("transaction", track));
            return false;
          },
        },
      }),
    ];
  },
});

export const references: Extensions = [
  reference("bookmarkMention", "[[bookmark:", false, Mention, openPost),
  reference("bookmarkEmbed", "![[bookmark:", true, Embed, openPost),
  reference("pageLink", "[[page:", true, PageLink, openPage),
  creatorMention,
  bookmarkMenu,
  savedLinkPaste,
];
