import { autoUpdate, computePosition, flip, offset, type Placement, type ReferenceElement, shift } from "@floating-ui/dom";
import { Extension, type Editor as Tiptap } from "@tiptap/core";
import type { Range } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection, Plugin as ProseMirrorPlugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { BookmarkPlus, Check, ChevronDown, LinkIcon, type LucideIcon } from "lucide-react";
import { api } from "../api.ts";
import { Spinner } from "../components/ui/spinner.tsx";
import { DISPLAYS, displayOf, insertRef, switchRef } from "./display.tsx";

type Choice = { label: string; icon: LucideIcon };
type Props = { title: string; choices: readonly Choice[]; checked?: number; active: number; busy?: number; pick(i: number): void; hover(i: number): void };

function Menu({ title, choices, checked, active, busy, pick, hover }: Props) {
  return (
    <div
      role="listbox"
      className="rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
      // Keep the caret in the editor while the menu is used with the mouse.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">{title}</div>
      {choices.map(({ label, icon: Icon }, i) => (
        <div
          key={label}
          role="option"
          aria-selected={i === active}
          data-active={i === active || undefined}
          className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm data-active:bg-accent"
          onMouseMove={() => hover(i)}
          onClick={() => pick(i)}
        >
          <span className="flex shrink-0 text-muted-foreground [&_svg]:size-4.5">{busy === i ? <Spinner /> : <Icon />}</span>
          <span className="flex-1 truncate">{label}</span>
          {i === checked && <Check className="size-4 shrink-0 text-muted-foreground" />}
        </div>
      ))}
    </div>
  );
}

type Popup = { close(): void; key(event: KeyboardEvent): boolean };
// One menu at a time across every editor on the page.
let active: Popup | undefined;

/** Opens Menu at anchor. ↑↓ move, Enter picks, Esc closes; any other key, a blur, or a transaction stay() refuses closes it. */
function popup(
  editor: Tiptap,
  anchor: ReferenceElement,
  placement: Placement,
  menu: Pick<Props, "title" | "choices" | "checked" | "pick"> & { stay(transaction: Transaction): boolean; preview?(i: number): void; cancel?(): void },
) {
  active?.close();
  let props: Props = { ...menu, active: menu.checked ?? 0, hover: (i) => set({ active: i }) };
  const set = (next: Partial<Props>) => renderer.updateProps((props = { ...props, ...next }));
  // Sized before React renders into it, so the first placement is already right.
  const renderer = new ReactRenderer(Menu, { editor, props, className: "fixed top-0 left-0 z-50 w-56" });
  const el = renderer.element as HTMLElement;
  document.body.append(el);
  const place = () =>
    void computePosition(anchor, el, { strategy: "fixed", placement, middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })] }).then(({ x, y }) =>
      Object.assign(el.style, { left: `${x}px`, top: `${y}px` }),
    );
  const stop = autoUpdate(anchor, el, place);

  const track = ({ transaction }: { transaction: Transaction }) => menu.stay(transaction) || close();
  const close = () => {
    if (active !== handle) return;
    active = undefined;
    editor.off("transaction", track).off("blur", close).off("destroy", close);
    stop();
    renderer.destroy();
    el.remove();
  };
  const handle = {
    close,
    set,
    place,
    busy: () => props.busy,
    key(event: KeyboardEvent) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = (props.active + step + props.choices.length) % props.choices.length;
        set({ active: next });
        menu.preview?.(next);
      }
      else if (event.key === "Enter") props.pick(props.active);
      else {
        if (event.key === "Escape") menu.cancel?.();
        close();
        // Esc only dismisses, and not the sheet around the editor too; any other key goes on into the document.
        if (event.key === "Escape") event.stopPropagation();
        return event.key === "Escape";
      }
      return true;
    },
  };
  active = handle;
  editor.on("transaction", track).on("blur", close).on("destroy", close);
  return handle;
}

// URL leads, so Enter keeps the paste as it is; only "Save as bookmark" adds to the library.
const PASTE_AS: Choice[] = [{ label: "URL", icon: LinkIcon }, ...DISPLAYS, { label: "Save as bookmark", icon: BookmarkPlus }];

let previewing = false;

/** The document as `base` was, with the bookmark `id` shown in display `display` in place of `range`; no id leaves `base`. The caret ends after it. */
function preview(editor: Tiptap, base: Node, range: Range, id: string | undefined, display: number) {
  previewing = true; // the menu's own edits must not close it
  try {
    const { doc, tr } = editor.state;
    const start = base.content.findDiffStart(doc.content);
    if (start !== null) {
      const end = base.content.findDiffEnd(doc.content)!;
      const overlap = start - Math.min(end.a, end.b);
      tr.replace(start, end.b + Math.max(overlap, 0), base.slice(start, end.a + Math.max(overlap, 0)));
    }
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, range.to)));
    if (id) insertRef(editor, range, id, display);
  } finally {
    previewing = false;
  }
}

/** The caret's line, where the menus hang from; it follows the caret as a preview moves it. */
const caretAnchor = (editor: Tiptap) => ({ contextElement: editor.view.dom, getBoundingClientRect: () => rect(editor, editor.state.selection.from) });

/** After a lone link is pasted, offers to turn it into a bookmark reference, shown as ↑↓ moves over it. Any other key, click or caret move dismisses it. */
function open(editor: Tiptap, url: string, start: number) {
  const base = editor.state.doc;
  const range = { from: start, to: start + url.length };
  let { from, to } = range;
  let caret = to;
  const lookup = api("GET /api/bookmarks", { query: { url, limit: 1 } }).then(([b]) => (b?.url === url ? b.id : undefined));
  let known: string | undefined;
  lookup.then((id) => (known = id), () => {});
  // Only a bookmark already in the library can be shown; "Save as bookmark" waits for Enter.
  const show = (i: number) => {
    preview(editor, base, range, i > 0 && i <= DISPLAYS.length ? known : undefined, i - 1);
    caret = editor.state.selection.from;
    menu.place();
  };
  const menu = popup(editor, caretAnchor(editor), "bottom-start", {
    title: "Paste as",
    choices: PASTE_AS,
    pick: (i) => void pick(i),
    preview: show,
    cancel: () => show(0),
    stay: ({ mapping, selection }) => {
      if (previewing) return true;
      from = mapping.map(from, -1);
      to = mapping.map(to);
      return selection.from === caret && selection.empty;
    },
  });

  async function pick(i: number) {
    if (!i) return show(0), menu.close();
    if (menu.busy() !== undefined) return;
    const save = i > DISPLAYS.length;
    if (!save && known) return show(i), menu.close();
    menu.set({ busy: i });
    const id = await lookup
      .catch(() => undefined)
      .then((found) => found ?? (save ? api("POST /api/bookmarks", { body: { url } }).then((b) => b.id) : undefined))
      .catch((e: unknown) => {
        menu.close();
        throw e;
      });
    // Dismissed while it saved: the link stays a link.
    if (active !== menu) return;
    menu.close();
    // Not in the library: the link stays a link.
    if (id && !editor.isDestroyed && to <= editor.state.doc.content.size && editor.state.doc.textBetween(from, to) === url) insertRef(editor, { from, to }, id, save ? 0 : i - 1);
  }
}

const rect = (editor: Tiptap, pos: number) => {
  const { left, top, bottom } = editor.view.coordsAtPos(pos);
  return new DOMRect(left, top, 0, bottom - top);
};

/** After a bookmark is mentioned on a line of its own (`base` is the document before it went in, `range` what it replaced), offers its other displays, shown as ↑↓ moves over them; Enter keeps the one shown, Esc goes back to the mention. */
export function offerDisplays(editor: Tiptap, base: Node, range: Range, id: string) {
  let caret = editor.state.selection.from;
  const show = (i: number) => {
    preview(editor, base, range, id, i);
    caret = editor.state.selection.from;
    menu.place();
  };
  const menu = popup(editor, caretAnchor(editor), "bottom-start", {
    title: "Show as",
    choices: DISPLAYS,
    checked: 0,
    pick: (i) => (show(i), menu.close()),
    preview: show,
    cancel: () => show(0),
    stay: ({ selection }) => previewing || (selection.from === caret && selection.empty),
  });
}

export const pasteAs = Extension.create({
  name: "pasteAs",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new ProseMirrorPlugin({
        props: {
          handlePaste(view, event) {
            active?.close();
            const url = event.clipboardData?.getData("text/plain").trim() ?? "";
            const { $from } = view.state.selection;
            if (!/^https?:\/\/\S+$/.test(url) || $from.parent.type.spec.code) return false;
            const start = view.state.selection.from;
            // The paste is applied after this returns; the menu opens on the text it left.
            queueMicrotask(() => {
              if (!editor.isDestroyed && editor.state.doc.textBetween(start, Math.min(start + url.length, editor.state.doc.content.size)) === url) open(editor, url, start);
            });
            return false;
          },
          handleKeyDown: (_view, event) => active?.key(event) ?? false,
        },
      }),
    ];
  },
});

function Trigger({ open }: { open(): void }) {
  return (
    <button
      type="button"
      aria-label="Show as"
      className="grid size-5 cursor-pointer place-items-center rounded-md border bg-popover text-muted-foreground shadow-xs/5 hover:text-foreground [&_svg]:size-3.5"
      onMouseDown={(e) => e.preventDefault()}
      onClick={open}
    >
      <ChevronDown />
    </button>
  );
}

/** The bookmark reference node view whose DOM holds el, by position. */
function refAt(view: EditorView, el: Element) {
  const pos = view.posAtDOM(el, 0);
  return displayOf(view.state.doc.nodeAt(pos)) >= 0 ? pos : undefined;
}

/** A button on the hovered or selected bookmark reference, or Alt+Enter on a selected one, opens "Show as" to switch its display in place. It floats over the reference, so nothing reflows. */
export const switchDisplay = Extension.create({
  name: "switchDisplay",
  addProseMirrorPlugins() {
    const editor = this.editor;
    let hovered: Element | undefined;
    let shown: { anchor: Element; stop(): void } | undefined;
    let trigger: ReactRenderer | undefined;
    let menu: Popup | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function openMenu(view: EditorView, pos: number) {
      editor.chain().focus().setNodeSelection(pos).run();
      const display = displayOf(view.state.doc.nodeAt(pos));
      menu = popup(editor, trigger!.element, "bottom-end", {
        title: "Show as",
        choices: DISPLAYS,
        checked: display,
        pick: (i) => {
          menu?.close();
          if (i !== display) switchRef(editor, pos, i);
        },
        stay: (tr) => !tr.docChanged && !tr.selectionSet,
      });
    }

    // The trigger sits on the hovered reference, else on the selected one; while its menu is open, on that one.
    function render(view: EditorView) {
      if (!hovered?.isConnected) hovered = undefined;
      const { selection } = view.state;
      const selected = view.hasFocus() && selection instanceof NodeSelection && displayOf(selection.node) >= 0 ? (view.nodeDOM(selection.from) as Element | null) : null;
      const anchor = (!(menu && active === menu) && hovered) || selected?.querySelector("[data-ref]");
      if (anchor === shown?.anchor) return;
      shown?.stop();
      shown = undefined;
      if (!trigger) {
        trigger = new ReactRenderer(Trigger, { editor, props: { open: () => shown && openMenu(view, refAt(view, shown.anchor)!) }, className: "fixed top-0 left-0 z-40" });
        trigger.element.addEventListener("mouseenter", () => clearTimeout(timer));
        trigger.element.addEventListener("mouseleave", () => hover(view, undefined));
      }
      const el = trigger.element as HTMLElement;
      if (!anchor || refAt(view, anchor) === undefined) return el.remove();
      document.body.append(el);
      const inline = view.state.doc.nodeAt(refAt(view, anchor)!)!.isInline;
      // A mention's trigger follows its first line, which the hover card opens under, so the card never covers it; a card's sits in its top right corner.
      const place = () => {
        const r = inline ? anchor.getClientRects()[0]! : anchor.getBoundingClientRect();
        Object.assign(el.style, inline ? { left: `${Math.min(r.right + 2, innerWidth - el.offsetWidth)}px`, top: `${r.top + (r.height - el.offsetHeight) / 2}px` } : { left: `${r.right - el.offsetWidth - 8}px`, top: `${r.top + 8}px` });
      };
      shown = { anchor, stop: autoUpdate(anchor, el, place) };
    }

    const hover = (view: EditorView, el: Element | undefined) => {
      clearTimeout(timer);
      if (el) return void ((hovered = el), render(view));
      // A moment's grace lets the pointer travel from the reference to its trigger.
      timer = setTimeout(() => {
        hovered = undefined;
        render(view);
      }, 300);
    };

    return [
      new ProseMirrorPlugin({
        view(view) {
          // Plain listeners: ProseMirror does not hand on events from inside a node view.
          const over = (e: Event) => {
            const el = (e.target as Element).closest?.("[data-ref]");
            hover(view, el && refAt(view, el) !== undefined ? el : undefined);
          };
          const out = () => hover(view, undefined);
          const update = () => render(view);
          view.dom.addEventListener("mouseover", over);
          view.dom.addEventListener("mouseleave", out);
          editor.on("focus", update).on("blur", update);
          return {
            update,
            destroy() {
              clearTimeout(timer);
              view.dom.removeEventListener("mouseover", over);
              view.dom.removeEventListener("mouseleave", out);
              editor.off("focus", update).off("blur", update);
              shown?.stop();
              trigger?.destroy();
              trigger?.element.remove();
            },
          };
        },
        props: {
          handleKeyDown(view, event) {
            const { selection } = view.state;
            if (event.key !== "Enter" || !event.altKey || !(selection instanceof NodeSelection) || displayOf(selection.node) < 0) return false;
            openMenu(view, selection.from);
            return true;
          },
        },
      }),
    ];
  },
});
