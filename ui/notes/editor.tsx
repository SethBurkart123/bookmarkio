import { HardBreak } from "@tiptap/extension-hard-break";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor as Tiptap } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { StarterKit } from "@tiptap/starter-kit";
import { Bold, Code, Italic, Link, Strikethrough } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/utils.ts";
import { references } from "./references.tsx";
import { slash } from "./slash.tsx";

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
      }),
      // Plain notes break lines with a single newline: write breaks back that way, not as "  \n".
      HardBreak.extend({ renderMarkdown: () => "\n" }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: () => latest.current.placeholder ?? "Write, or press / for commands" }),
      Markdown.configure({ markedOptions: { breaks: true } }),
      slash(() => (latest.current.compact ? undefined : latest.current.pageId)),
      ...references,
    ],
    onUpdate: ({ editor }) => latest.current.onChange(editor.getMarkdown()),
  });

  useLayoutEffect(() => {
    // Loading a document is not an edit: no onChange, nothing to undo back to.
    editor.chain().setMeta("addToHistory", false).setContent(props.value, { contentType: "markdown", emitUpdate: false }).run();
  }, [editor, props.docKey]);

  return (
    <>
      <EditorContent
        editor={editor}
        className={cn("notes-editor", props.className)}
        data-compact={props.compact || undefined}
      />
      <Toolbar editor={editor} />
    </>
  );
}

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
            <button
              key={mark}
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
          ))}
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
