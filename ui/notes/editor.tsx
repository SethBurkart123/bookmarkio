import { openClip } from "../clip-time";
import { HardBreak } from "@tiptap/extension-hard-break";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Table, TableCell, TableHeader, TableRow, TableView, renderTableToMarkdown } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as Block } from "@tiptap/pm/model";
import { Extension, Node, type Editor as Tiptap } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { StarterKit } from "@tiptap/starter-kit";
import { Bold, Code, Italic, Link, Strikethrough } from "lucide-react";
import { Marked, type marked } from "marked";
import { useLayoutEffect, useRef, useState } from "react";
import { Tooltip } from "@/components/fluid/tooltip";
import { cn } from "../lib/utils.ts";
import { cleanHTML, pasteMarkdown } from "./clipboard.ts";
import { references } from "./references.tsx";
import { DatabaseEmbed } from "./database/embed.tsx";
import { pasteAs } from "./paste.tsx";
import { slash } from "./slash.tsx";
import { uploads } from "./upload.tsx";

/** value is read on mount and again whenever docKey changes (another page/bookmark, or a newer copy from the server). onChange gets the whole document as markdown after every edit. pageId enables "/page". compact: the bookmark note (small type, no page blocks). */
export function Editor(props: {
  value: string;
  docKey: string;
  onChange(markdown: string): void;
  pageId?: string;
  compact?: boolean;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}) {
  // The editor is created once; this ref lets it read the latest props.
  const latest = useRef(props);
  latest.current = props;

  const editor = useEditor({
    injectCSS: false,
    immediatelyRender: true,
    autofocus: props.autoFocus ? "end" : false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, linkOnPaste: true },
        hardBreak: false,
        codeBlock: { HTMLAttributes: { spellcheck: "false" } },
      }),
      // Plain notes break lines with a single newline: write breaks back that way, not as "  \n".
      // A heading is one line in markdown: a break inside one is written as a space.
      HardBreak.extend({ renderMarkdown: (_node, _helpers, ctx) => (ctx.parentType === "heading" ? " " : "\n") }),
      TaskList,
      TaskItem.configure({ nested: true }),
      ...tables,
      Placeholder.configure({ placeholder: () => latest.current.placeholder ?? "Write, or press / for commands" }),
      // Its own Marked, as the extension registers tokenizers on it; typed as the global, but an instance has all it uses.
      Markdown.configure({ marked: new Marked({ breaks: true }) as unknown as typeof marked }),
      ...raw,
      slash(() => (latest.current.compact ? undefined : latest.current.pageId)),
      ...references,
      DatabaseEmbed,
      uploads,
      pasteAs,
      pasteMarkdown,
    ],
    // WebKit reads autocorrect and autocapitalize from the editing root only, so the root drops them while the caret is in code.
    editorProps: {
      attributes: ({ selection: { $from } }) => ($from.parent.type.spec.code || $from.marks().some((m) => m.type.name === "code") ? CODE : {}),
      // Copied text is the selection's markdown, so a card or mention keeps its reference outside the editor.
      clipboardTextSerializer: (slice): string => editor.markdown!.serialize({ type: "doc", content: slice.content.toJSON() }),
      // Cards and chips take no native highlight: a selection across them marks each one inside it.
      decorations: ({ doc, selection: { from, to } }) => {
        const inside: Decoration[] = [];
        doc.nodesBetween(from, to, (node, pos) => {
          if (node.type.spec.atom && pos >= from && pos + node.nodeSize <= to) inside.push(Decoration.node(pos, pos + node.nodeSize, { class: "is-selected" }));
        });
        return DecorationSet.create(doc, inside);
      },
      transformPastedHTML: (html) => cleanHTML(html).innerHTML,
    },
    onUpdate: ({ editor }) => latest.current.onChange(editor.getMarkdown()),
  });

  useLayoutEffect(() => {
    // Loading a document is not an edit: no onChange, nothing to undo back to. The caret stays where it was (a newer copy of the same page).
    const { from, to } = editor.state.selection;
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setContent(props.value, { contentType: "markdown", emitUpdate: false })
      .command(({ tr }) => {
        const at = (pos: number) => tr.doc.resolve(Math.min(pos, tr.doc.content.size));
        tr.setSelection(TextSelection.between(at(from), at(to)));
        return true;
      })
      .run();
  }, [editor, props.docKey]);

  return (
    <>
      <EditorContent
        editor={editor}
        className={cn("notes-editor", props.className)}
        onClickCapture={(event) => {
          const link = (event.target as Element).closest("a");
          if (link && openClip(link)) event.preventDefault();
        }}
        data-compact={props.compact || undefined}
      />
      <Toolbar editor={editor} />
    </>
  );
}

/** The caret at the end of the editor in root, on a new empty line when the document ends in a block that takes no typing. */
export function focusEnd(root: Element | null) {
  const editor = root?.querySelector<HTMLElement & { editor?: Tiptap }>(".ProseMirror")?.editor;
  if (!editor) return;
  const { doc } = editor.state;
  const chain = editor.chain();
  if (doc.lastChild?.isLeaf || doc.lastChild?.type.spec.code) chain.insertContentAt(doc.content.size, { type: "paragraph" });
  chain.focus("end").run();
}

const CODE = { spellcheck: "false", autocorrect: "off", autocapitalize: "off", autocomplete: "off" };

/** Markdown the schema has no node for (an HTML block, a link definition) is kept as its source, so an edit elsewhere never deletes it. */
const RawBlock = Node.create({
  name: "rawMarkdown",
  group: "block",
  atom: true,
  addAttributes: () => ({ raw: { default: "", rendered: false } }),
  parseHTML: () => [{ tag: "pre[data-raw]", priority: 60, getAttrs: (el) => ({ raw: el.textContent }) }],
  renderHTML: ({ node }) => ["pre", { "data-raw": "" }, node.attrs.raw],
  markdownTokenName: "html",
  parseMarkdown: (token) => ({ type: "rawMarkdown", attrs: { raw: (token.raw ?? "").replace(/\n+$/, "") } }),
  renderMarkdown: (node) => node.attrs?.raw ?? "",
});

/** An image keeps its exact markdown; an http(s) one is shown. */
const Image = Node.create({
  name: "markdownImage",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    raw: { default: "", parseHTML: (el) => el.dataset.raw, renderHTML: ({ raw }) => ({ "data-raw": raw }) },
    src: { default: "", rendered: false },
    alt: { default: "", rendered: false },
  }),
  parseHTML: () => [{ tag: "[data-raw]:not(pre)" }],
  renderHTML: ({ node, HTMLAttributes }) =>
    /^https?:\/\//i.test(node.attrs.src) ? ["img", { ...HTMLAttributes, src: node.attrs.src, alt: node.attrs.alt }] : ["code", HTMLAttributes, node.attrs.raw],
  markdownTokenName: "image",
  parseMarkdown: (token) => ({ type: "markdownImage", attrs: { raw: token.raw, src: token.href, alt: token.text } }),
  renderMarkdown: (node) => node.attrs?.raw ?? "",
});

const raw = [
  RawBlock,
  Image,
  // The other block token nothing parses takes the same fallback.
  Extension.create({ name: "raw-def", markdownTokenName: "def", parseMarkdown: RawBlock.config.parseMarkdown }),
];

const PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>`;

/** A table with a slim "+" bar on its right edge (adds a column) and its bottom edge (adds a row). */
class AddBars extends TableView {
  constructor(node: Block, cellMinWidth: number, view: EditorView, attrs?: Record<string, unknown>) {
    super(node, cellMinWidth, view, attrs);
    const bar = (label: string, row: () => Element, add: "addColumnAfter" | "addRowAfter") => {
      const button = this.dom.appendChild(document.createElement("button"));
      Object.assign(button, { type: "button", className: "table-add", ariaLabel: label, contentEditable: "false", tabIndex: -1, innerHTML: PLUS });
      button.onmousedown = (event) => event.preventDefault();
      // From the row's last cell: the new column's header, or the new row's first cell, takes the caret.
      button.onclick = () => {
        const cells = row();
        const at = view.posAtDOM(cells, cells.childNodes.length);
        (view.dom as HTMLElement & { editor: Tiptap }).editor
          .chain()
          .focus()
          .command(({ tr }) => {
            tr.setSelection(TextSelection.near(tr.doc.resolve(at), -1));
            return true;
          })
          [add]()
          .goToNextCell()
          .run();
      };
    };
    bar("Add column", () => this.contentDOM.firstElementChild!, "addColumnAfter");
    bar("Add row", () => this.contentDOM.lastElementChild!, "addRowAfter");
  }
}

export const tables = [
  // The stock renderer pads a table with blank lines the block join already adds.
  Table.extend({ renderMarkdown: (node, h) => renderTableToMarkdown(node, h).trim() }).configure({ View: AddBars }),
  TableRow,
  TableHeader,
  TableCell,
];

const MARKS = [
  ["bold", "Bold", <Bold />],
  ["italic", "Italic", <Italic />],
  ["strike", "Strikethrough", <Strikethrough />],
  ["code", "Code", <Code />],
] as const;

const BUTTON =
  "grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:text-brand [&_svg]:size-4";

/** The formatting bar over a text selection; the link button swaps the bar for a URL field. */
function Toolbar({ editor }: { editor: Tiptap }) {
  const active = useEditorState({ editor, selector: ({ editor }) => [...MARKS.map(([mark]) => editor.isActive(mark)), editor.isActive("link")] });
  const [href, setHref] = useState<string>();
  const link = () => {
    const chain = editor.chain().focus().extendMarkRange("link");
    (href ? chain.setLink({ href }) : chain.unsetLink()).run();
    setHref(undefined);
  };

  return (
    <BubbleMenu
      editor={editor}
      // Text only: a selected chip, card or page link has nothing to format.
      shouldShow={({ state, view, element }) => state.selection instanceof TextSelection && !state.selection.empty && !editor.isActive("codeBlock") && (view.hasFocus() || element.contains(document.activeElement))}
      options={{ placement: "top", offset: 8, onHide: () => setHref(undefined) }}
      className="z-50 flex items-center gap-0.5 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg/5"
    >
      {href === undefined ? (
        <>
          {MARKS.map(([mark, label, icon], i) => (
            <Tooltip key={mark} content={label}>
              <button
                type="button"
                aria-label={label}
                aria-pressed={active[i]}
                data-active={active[i] || undefined}
                className={BUTTON}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleMark(mark).run()}
              >
                {icon}
              </button>
            </Tooltip>
          ))}
          <Tooltip content="Link">
            <button
              type="button"
              aria-label="Link"
              aria-pressed={active[MARKS.length]}
              data-active={active[MARKS.length] || undefined}
              className={BUTTON}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setHref(editor.getAttributes("link").href ?? "")}
            >
              <Link />
            </button>
          </Tooltip>
        </>
      ) : (
        <input
          autoFocus
          value={href}
          placeholder="Paste a link"
          aria-label="Link"
          className="h-7 w-64 bg-transparent px-2 text-sm outline-none placeholder:text-muted-foreground"
          onChange={(e) => setHref(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault(); // else WebKit hands the Enter to the editor that link() just focused
              link();
            }
            if (e.key === "Escape") {
              setHref(undefined);
              editor.commands.focus();
            }
          }}
        />
      )}
    </BubbleMenu>
  );
}
