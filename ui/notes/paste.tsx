import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { Extension, type Editor as Tiptap } from "@tiptap/core";
import { Plugin as ProseMirrorPlugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import { AtSign, BookmarkIcon, LinkIcon, PanelTop } from "lucide-react";
import { api } from "../api.ts";
import { Spinner } from "../components/ui/spinner.tsx";

type Choice = { label: string; icon: typeof AtSign; node?: { type: "bookmarkMention" | "bookmarkEmbed"; view?: "card" | "compact" } };
const CHOICES: Choice[] = [
  { label: "Mention", icon: AtSign, node: { type: "bookmarkMention" } },
  { label: "Embed", icon: PanelTop, node: { type: "bookmarkEmbed", view: "card" } },
  { label: "Bookmark", icon: BookmarkIcon, node: { type: "bookmarkEmbed", view: "compact" } },
  { label: "URL", icon: LinkIcon },
];

type Props = { active: number; busy?: number; pick(i: number): void; hover(i: number): void };

function Menu({ active, busy, pick, hover }: Props) {
  return (
    <div
      role="listbox"
      className="w-56 rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
      // Keep the caret in the editor while the menu is used with the mouse.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">Paste as</div>
      {CHOICES.map(({ label, icon: Icon }, i) => (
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
        </div>
      ))}
    </div>
  );
}

/** After a lone link is pasted, offers to turn it into a bookmark reference. Any other key, click or caret move dismisses it. */
function open(editor: Tiptap, url: string, start: number) {
  let from = start;
  let to = start + url.length;
  const lookup = api("GET /api/bookmarks", { query: { url, limit: 1 } }).then(([b]) => (b?.url === url ? b.id : undefined));
  lookup.catch(() => {});
  let props: Props = { active: 0, pick: (i) => void pick(i), hover: (i) => set({ active: i }) };
  const set = (next: Partial<Props>) => renderer.updateProps((props = { ...props, ...next }));
  const renderer = new ReactRenderer(Menu, { editor, props, className: "fixed top-0 left-0 z-50" });
  const el = renderer.element as HTMLElement;
  document.body.append(el);
  const anchor = { contextElement: editor.view.dom, getBoundingClientRect: () => rect(editor, to) };
  const stop = autoUpdate(anchor, el, () =>
    void computePosition(anchor, el, {
      strategy: "fixed",
      placement: "bottom-start",
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
    }).then(({ x, y }) => Object.assign(el.style, { left: `${x}px`, top: `${y}px` })),
  );

  const track = ({ transaction }: { transaction: Transaction }) => {
    from = transaction.mapping.map(from, -1);
    to = transaction.mapping.map(to);
    if (editor.state.selection.from !== to || !editor.state.selection.empty) close();
  };
  const close = () => {
    if (active !== handle) return;
    active = undefined;
    editor.off("transaction", track).off("blur", close).off("destroy", close);
    stop();
    renderer.destroy();
    el.remove();
  };

  async function pick(i: number) {
    const node = CHOICES[i]!.node;
    if (!node) return close();
    if (props.busy !== undefined) return;
    set({ busy: i });
    const id = await lookup
      .catch(() => undefined)
      .then((found) => found ?? api("POST /api/bookmarks", { body: { url } }).then((b) => b.id))
      .catch((e: unknown) => {
        close();
        throw e;
      });
    // Dismissed while it saved: the link stays a link.
    if (active !== handle) return;
    close();
    const { doc, schema, tr } = editor.state;
    if (editor.isDestroyed || to > doc.content.size || doc.textBetween(from, to) !== url) return;
    const ref = schema.nodes[node.type]!.create({ id, view: node.view });
    if (node.type === "bookmarkMention") tr.replaceWith(from, to, ref);
    else {
      // A card takes the link's line when the link was all of it, else goes in below; the caret lands on a new line under it.
      tr.delete(from, to);
      const $at = tr.doc.resolve(from);
      const at = $at.parent.content.size ? $at.after() : $at.before();
      tr.replaceWith(at, $at.parent.content.size ? at : $at.after(), [ref, schema.nodes.paragraph!.create()]);
      tr.setSelection(TextSelection.create(tr.doc, at + ref.nodeSize + 1));
    }
    editor.view.dispatch(tr.scrollIntoView());
  }

  const handle = {
    close,
    key(event: KeyboardEvent) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        set({ active: (props.active + step + CHOICES.length) % CHOICES.length });
      }
      else if (event.key === "Enter") void pick(props.active);
      else {
        close();
        // Esc only dismisses; any other key goes on into the document.
        return event.key === "Escape";
      }
      return true;
    },
  };
  active = handle;
  editor.on("transaction", track).on("blur", close).on("destroy", close);
}

const rect = (editor: Tiptap, pos: number) => {
  const { left, top, bottom } = editor.view.coordsAtPos(pos);
  return new DOMRect(left, top, 0, bottom - top);
};

// One menu at a time across every editor on the page.
let active: { close(): void; key(event: KeyboardEvent): boolean } | undefined;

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
