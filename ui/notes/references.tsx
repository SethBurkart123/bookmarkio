import { Extension, Node, type Extensions, type Range, type Editor as Tiptap } from "@tiptap/core";
import { Plugin as ProseMirrorPlugin } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { FileTextIcon } from "lucide-react";
import { type FC, type MouseEvent, useEffect, useState } from "react";
import type { RenderedBookmark } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { Icon, type Plugin } from "../feed.tsx";
import { menu } from "./menu.tsx";
import { openPage, pageTitle, usePages } from "./pages.ts";

// One fetch per bookmark however many references a page has; a missing one resolves to null.
const bookmarks = new Map<string, Promise<RenderedBookmark | null>>();
function bookmark(id: string) {
  if (!bookmarks.has(id)) bookmarks.set(id, api("GET /api/bookmarks/:id", { id, query: { view: "card" } }).catch(() => null));
  return bookmarks.get(id)!;
}
let plugins: Promise<Plugin[]> | undefined;
const loadPlugins = () => (plugins ??= api("GET /api/plugins").catch(() => []));
const GLOBE: Plugin = { id: "", name: "" };

/** undefined while loading, null when the bookmark is gone. */
function useBookmark(id: string) {
  const [state, setState] = useState<{ b: RenderedBookmark; plugin: Plugin } | null>();
  useEffect(() => {
    let live = true;
    setState(undefined);
    void Promise.all([bookmark(id), loadPlugins()]).then(([b, list]) => {
      if (live) setState(b && { b, plugin: list.find((p) => p.id === b.plugin) ?? GLOBE });
    });
    return () => void (live = false);
  }, [id]);
  return state;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const label = (b: RenderedBookmark) => b.author || b.title || oneLine(b.text) || b.url;
const openPost = (id: string) => dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: id }));

function Mention({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  return (
    <NodeViewWrapper
      as="span"
      data-ref
      className="inline-flex max-w-[32ch] cursor-pointer items-baseline gap-1 rounded-md bg-muted px-1.5 align-baseline font-medium text-[0.9375em] leading-[1.6] transition-colors hover:bg-accent data-removed:cursor-default data-removed:font-normal data-removed:text-muted-foreground"
      data-removed={ref === null || undefined}
      onClick={() => ref && openPost(ref.b.id)}
    >
      {ref === undefined ? (
        <Skeleton className="h-3 w-20 self-center" />
      ) : ref ? (
        <>
          <Icon plugin={ref.plugin} className="size-3.5 self-center" />
          <span className="truncate">{label(ref.b)}</span>
        </>
      ) : (
        "Removed bookmark"
      )}
    </NodeViewWrapper>
  );
}

const INTERACTIVE = "a, button, details, video, audio, input, label";

function Embed({ node }: ReactNodeViewProps) {
  const ref = useBookmark(node.attrs.id);
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      className="my-2 cursor-pointer select-none rounded-xl border bg-card p-4 transition-colors hover:bg-accent/48 data-removed:cursor-default data-removed:px-4 data-removed:py-2.5 data-removed:hover:bg-card"
      data-removed={ref === null || undefined}
      onClick={(e: MouseEvent) => ref && !(e.target as Element).closest(INTERACTIVE) && openPost(ref.b.id)}
    >
      {ref === undefined ? (
        <Skeleton className="h-16" />
      ) : ref ? (
        // Clamped like a timeline row, so a long post stays a card.
        <div data-view="card" className="plugin-body max-h-200 overflow-clip" dangerouslySetInnerHTML={{ __html: ref.b.html }} />
      ) : (
        <span className="text-muted-foreground text-sm">Removed bookmark</span>
      )}
    </NodeViewWrapper>
  );
}

function PageLink({ node }: ReactNodeViewProps) {
  const pages = usePages();
  const page = pages?.find((p) => p.id === node.attrs.id);
  return (
    <NodeViewWrapper
      data-ref
      data-drag-handle
      contentEditable={false}
      className="group/page my-0.5 flex cursor-pointer select-none items-center gap-2 rounded-md px-1 py-1 transition-colors hover:bg-accent"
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
function reference(name: string, syntax: string, block: boolean, view: FC<ReactNodeViewProps>) {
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
  async items(query) {
    const [rows, list] = await Promise.all([api("GET /api/bookmarks", { query: { q: query, limit: 8 } }), loadPlugins()]);
    return rows.map((b) => ({
      key: b.id,
      label: label(b),
      icon: <Icon plugin={list.find((p) => p.id === b.plugin) ?? GLOBE} />,
      detail: oneLine(b.text).slice(0, 100),
      run(editor, range) {
        const card = cardAt?.editor === editor && cardAt.pos === range.from;
        cardAt = undefined;
        if (!card) return void editor.chain().focus().insertContentAt(range, [{ type: "bookmarkMention", attrs: { id: b.id } }, { type: "text", text: " " }]).run();
        editor.commands.deleteRange(range);
        insertCard(editor, range.from, { type: "bookmarkEmbed", attrs: { id: b.id } });
      },
    }));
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
            const from = view.state.selection.from;
            void api("GET /api/bookmarks", { query: { url, limit: 1 } })
              .then(([b]) => {
                const to = from + url.length;
                if (b?.url !== url || editor.isDestroyed || editor.state.doc.textBetween(from, Math.min(to, editor.state.doc.content.size)) !== url) return;
                const alone = editor.state.doc.resolve(from).parent.textContent === url;
                if (!alone) return void editor.chain().insertContentAt({ from, to }, { type: "bookmarkMention", attrs: { id: b.id } }).run();
                editor.commands.deleteRange({ from, to });
                insertCard(editor, from, { type: "bookmarkEmbed", attrs: { id: b.id } });
              })
              .catch(() => {});
            return false;
          },
        },
      }),
    ];
  },
});

export const references: Extensions = [
  reference("bookmarkMention", "[[bookmark:", false, Mention),
  reference("bookmarkEmbed", "![[bookmark:", true, Embed),
  reference("pageLink", "[[page:", true, PageLink),
  bookmarkMenu,
  savedLinkPaste,
];
