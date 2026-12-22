import { BoldIcon, CheckSquareIcon, CodeIcon, Heading2Icon, ItalicIcon, KeyboardIcon, ListIcon, QuoteIcon, SlashIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { exposed, post } from "../bridge.ts";
import { PageView, flush, flushDatabases, settleLive, usePages } from "../../../ui/embed.ts";

// Only what the bar calls; tiptap's own chain type depends on every loaded extension.
type Chain = {
  focus(): Chain;
  toggleBold(): Chain;
  toggleItalic(): Chain;
  toggleHeading(attrs: { level: number }): Chain;
  toggleBulletList(): Chain;
  toggleTaskList(): Chain;
  toggleBlockquote(): Chain;
  toggleCode(): Chain;
  insertContent(text: string): Chain;
  run(): boolean;
};
type Tiptap = { chain(): Chain; isActive(name: string, attrs?: object): boolean; commands: { blur(): boolean } };

/** The editor tiptap hangs on its root element. */
const editor = () => (document.querySelector(".notes-editor .ProseMirror") as (HTMLElement & { editor?: Tiptap }) | null)?.editor;

const COMMANDS: Record<string, (e: Tiptap) => boolean> = {
  bold: (e) => e.chain().focus().toggleBold().run(),
  italic: (e) => e.chain().focus().toggleItalic().run(),
  heading: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  bullets: (e) => e.chain().focus().toggleBulletList().run(),
  todo: (e) => e.chain().focus().toggleTaskList().run(),
  quote: (e) => e.chain().focus().toggleBlockquote().run(),
  code: (e) => e.chain().focus().toggleCode().run(),
  // The slash menu opens on a typed "/", as on desktop.
  slash: (e) => e.chain().focus().insertContent("/").run(),
  done: (e) => e.commands.blur(),
};

/** A page as the desktop edits it, with the title kept in step with the native navigation bar. */
export function PageSurface({ id }: { id: string }) {
  const pages = usePages();
  const summary = pages?.find((p) => p.id === id);

  useEffect(() => {
    // One that fails leaves the others their time: the app destroys the view when this settles.
    exposed.flush = () => Promise.allSettled([flush(`page:${id}`), flushDatabases(), settleLive()]);
    exposed.command = (name) => {
      const e = editor();
      return !!e && !!COMMANDS[name]?.(e);
    };
    // The title field is the desktop's; the app's bar follows what is typed there.
    const onInput = (e: Event) => {
      const field = e.target as HTMLElement;
      if (field.matches('textarea[aria-label="Title"]')) post({ type: "title", title: (field as HTMLTextAreaElement).value });
    };
    addEventListener("input", onInput, true);
    return () => removeEventListener("input", onInput, true);
  }, [id]);
  useEffect(() => {
    if (summary) post({ type: "title", title: summary.title, icon: summary.icon ?? null });
  }, [summary?.title, summary?.icon]);

  return (
    <div data-surface="page" className="h-svh">
      <PageView id={id} />
      <FormatBar />
    </div>
  );
}

/** Formatting above the keyboard while the document has the caret: the touch stand-in for the desktop's shortcuts. */
function FormatBar() {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [, redraw] = useState(0);

  useEffect(() => {
    const focus = () => setOpen(!!document.activeElement?.closest(".notes-editor"));
    // The keyboard shrinks the visual viewport; the bar rides on top of it.
    const viewport = window.visualViewport;
    const move = () => viewport && setOffset(-(innerHeight - viewport.height - viewport.offsetTop));
    const selection = () => redraw((n) => n + 1);
    addEventListener("focusin", focus);
    addEventListener("focusout", () => setTimeout(focus, 0));
    document.addEventListener("selectionchange", selection);
    viewport?.addEventListener("resize", move);
    viewport?.addEventListener("scroll", move);
    return () => {
      removeEventListener("focusin", focus);
      document.removeEventListener("selectionchange", selection);
      viewport?.removeEventListener("resize", move);
      viewport?.removeEventListener("scroll", move);
    };
  }, []);

  if (!open) return null;
  const e = editor();
  const button = (name: string, label: string, icon: ReactNode, active?: boolean) => (
    <button
      key={name}
      type="button"
      aria-label={label}
      aria-pressed={active}
      // Keeps the caret where it is: a tap that took focus would close the keyboard first.
      onPointerDown={(ev) => ev.preventDefault()}
      onClick={() => exposed.command?.(name)}
      className="grid size-10 shrink-0 place-items-center rounded-lg text-foreground aria-pressed:bg-accent [&_svg]:size-5"
    >
      {icon}
    </button>
  );
  return (
    <div className="ios-format-bar" style={{ "--keyboard-offset": `${offset}px` } as React.CSSProperties} role="toolbar" aria-label="Formatting">
      <div className="flex items-center gap-0.5 overflow-x-auto px-2 py-1 [scrollbar-width:none]">
        {button("slash", "Insert a block", <SlashIcon />)}
        {button("bold", "Bold", <BoldIcon />, e?.isActive("bold"))}
        {button("italic", "Italic", <ItalicIcon />, e?.isActive("italic"))}
        {button("heading", "Heading", <Heading2Icon />, e?.isActive("heading", { level: 2 }))}
        {button("bullets", "Bulleted list", <ListIcon />, e?.isActive("bulletList"))}
        {button("todo", "To-do list", <CheckSquareIcon />, e?.isActive("taskList"))}
        {button("quote", "Quote", <QuoteIcon />, e?.isActive("blockquote"))}
        {button("code", "Code", <CodeIcon />, e?.isActive("code"))}
        <span className="ms-auto" />
        {button("done", "Hide keyboard", <KeyboardIcon />)}
      </div>
    </div>
  );
}
