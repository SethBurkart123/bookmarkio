import type { Range, Editor as Tiptap } from "@tiptap/core";
import type { Node, Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { AtSign, PanelLeft, PanelTop } from "lucide-react";

/** The three ways a bookmark reference is shown; a display is its index here. */
export const DISPLAYS = [
  { label: "Mention", icon: AtSign, type: "bookmarkMention", view: undefined },
  { label: "Compact", icon: PanelLeft, type: "bookmarkEmbed", view: "compact" },
  { label: "Full", icon: PanelTop, type: "bookmarkEmbed", view: "card" },
] as const;

/** The display node is shown in, or -1 when it is no bookmark reference. */
export const displayOf = (node: Node | null | undefined) =>
  DISPLAYS.findIndex((d) => d.type === node?.type.name && (!d.view || d.view === node.attrs.view));

const create = (schema: Schema, id: string, display: number) =>
  schema.nodes[DISPLAYS[display]!.type]!.create({ id, view: DISPLAYS[display]!.view });

/** Puts the bookmark in place of range: a mention inline with a space after it; a card on the range's line when nothing else is on it, else on a line below. The caret goes after it, so typing on does not replace it. */
export function insertRef(editor: Tiptap, range: Range, id: string, display: number) {
  const { tr, schema } = editor.state;
  const ref = create(schema, id, display);
  if (ref.isInline) tr.replaceWith(range.from, range.to, [ref, schema.text(" ")]);
  else {
    tr.delete(range.from, range.to);
    const $at = tr.doc.resolve(range.from);
    const at = $at.parent.content.size ? $at.after() : $at.before();
    tr.replaceWith(at, $at.after(), [ref, schema.nodes.paragraph!.create()]);
    tr.setSelection(TextSelection.create(tr.doc, at + ref.nodeSize + 1));
  }
  editor.view.dispatch(tr.scrollIntoView());
}

/** Shows the reference at pos in another display, in one undo step; it stays selected. */
export function switchRef(editor: Tiptap, pos: number, display: number) {
  const { tr, schema, doc } = editor.state;
  const node = doc.nodeAt(pos)!;
  const ref = create(schema, node.attrs.id, display);
  let at = pos;
  if (ref.type === node.type) tr.setNodeMarkup(pos, undefined, ref.attrs);
  else if (ref.isInline) {
    tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.paragraph!.create(null, ref));
    at = pos + 1;
  } else {
    // The mention leaves its line for the card; the text either side of it stays, each part on a line of its own.
    const $pos = doc.resolve(pos);
    const line = $pos.parent;
    const [before, after] = [line.content.cut(0, $pos.parentOffset), line.content.cut($pos.parentOffset + node.nodeSize)].map((part) =>
      part.textBetween(0, part.size, "", "￼").trim() ? line.copy(part) : undefined,
    );
    at = $pos.before() + (before?.nodeSize ?? 0);
    tr.replaceWith($pos.before(), $pos.after(), [before, ref, after].filter((n) => n !== undefined));
  }
  tr.setSelection(NodeSelection.create(tr.doc, at));
  editor.view.dispatch(tr.scrollIntoView());
}
