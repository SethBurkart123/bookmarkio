import { Extension, type Editor as Tiptap } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import type { ResolvedPos } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { toastManager } from "@/components/ui/toast";
import { mediaSrc } from "../../src/contracts.ts";
import { upload } from "../add.tsx";
import { bytes } from "../api.ts";
import { bookmark } from "./references.tsx";

const key = new PluginKey<DecorationSet>("upload");

/** The file as it will look once it lands, dimmed, with a bar along its foot that fills as it uploads. */
function placeholder(file: File, src: string | undefined) {
  const box = document.createElement("div");
  box.contentEditable = "false";
  if (src) {
    box.className = "relative mx-auto my-2 w-fit max-w-full overflow-hidden rounded-lg";
    box.append(Object.assign(new Image(), { src, className: "block max-w-full opacity-50" }));
  } else {
    box.className = "relative my-2 flex flex-col gap-1 overflow-hidden rounded-xl border bg-card p-4 text-muted-foreground";
    const name = Object.assign(document.createElement("span"), { textContent: file.name, className: "truncate font-medium" });
    box.append(name, Object.assign(document.createElement("span"), { textContent: bytes(file.size), className: "text-sm" }));
  }
  const bar = box.appendChild(document.createElement("div"));
  bar.className = "absolute bottom-0 left-0 h-0.5 w-0 bg-brand transition-[width] duration-300 ease-out";
  return { box, bar };
}

/** Uploads each file into a block of its own: in place of the line at $at when it is empty, else below it. */
function uploadFiles(view: EditorView, files: File[], $at: ResolvedPos) {
  // Between two cells or two rows (a drop on a cell's edge, a selection of whole cells), the cell there takes the files.
  const role = () => $at.parent.type.spec.tableRole as string | undefined;
  // One way only, so an empty row (one a rowspan covers) cannot turn the walk back on itself.
  const step = $at.nodeBefore ? -1 : 1;
  for (let n = 0; (role() === "row" || role() === "table") && n <= view.state.doc.content.size; n++) $at = view.state.doc.resolve($at.pos + step);
  const at = !$at.depth || role()?.endsWith("cell") ? $at.pos : $at.parent.content.size ? $at.after() : $at.before();
  const widgets = files.map((file, i) => {
    const src = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
    const { box, bar } = placeholder(file, src);
    const id = {};
    // Before anything later inserted at the same spot, so the files land in the order they were given.
    const widget = Decoration.widget(at, box, { id, side: i - files.length });
    upload([file], (done) => void (bar.style.width = `${done * 100}%`))
      .then(async ([b]) => {
        // Landing only once the card can show at once, so the placeholder never gives way to a skeleton.
        await bookmark(b!.id);
        if (src) await Object.assign(new Image(), { src: mediaSrc(b!.attachments[0]!) }).decode().catch(() => {});
        land(view, id, b!.id);
      })
      .catch((e: Error) => {
        land(view, id);
        toastManager.add({ type: "error", title: e.message });
      })
      .finally(() => src && URL.revokeObjectURL(src));
    return widget;
  });
  view.dispatch(view.state.tr.setMeta(key, { add: widgets }));
}

/** Swaps the placeholder for the file's card in one step; without an id it only goes. */
function land(view: EditorView, id: object, bookmarkId?: string) {
  if (view.isDestroyed) return;
  const [widget] = key.getState(view.state)!.find(undefined, undefined, (spec) => spec.id === id);
  if (!widget) return;
  const tr = view.state.tr.setMeta(key, { remove: id });
  if (bookmarkId) tr.insert(widget.from, view.state.schema.nodes.bookmarkEmbed!.create({ id: bookmarkId }));
  view.dispatch(tr);
}

/** The OS file picker; what is picked uploads at the caret. */
export function pickFiles(editor: Tiptap) {
  const input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
  input.onchange = () => input.files?.length && uploadFiles(editor.view, [...input.files], editor.state.selection.$from);
  input.click();
}

/** Files pasted or dropped into the editor upload as file bookmarks and land as their cards. */
export const uploads = Extension.create({
  name: "uploads",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply(tr: Transaction, set) {
          // Another document loaded: its uploads have nowhere to land.
          if (tr.getMeta("preventUpdate")) return DecorationSet.empty;
          const meta = tr.getMeta(key) as { add?: Decoration[]; remove?: object } | undefined;
          set = set.map(tr.mapping, tr.doc);
          if (meta?.add) set = set.add(tr.doc, meta.add);
          if (meta?.remove) set = set.remove(set.find(undefined, undefined, (spec) => spec.id === meta.remove));
          return set;
        },
      },
      props: {
        decorations: (state) => key.getState(state),
        handlePaste(view, event) {
          const data = event.clipboardData;
          // Rich text from an office app carries a picture of itself too; that paste is the text.
          if (!data?.files.length || (data.getData("text/html") && data.getData("text/plain"))) return false;
          uploadFiles(view, [...data.files], view.state.selection.$from);
          return true;
        },
        handleDrop(view, event, _slice, moved) {
          const files = event.dataTransfer?.files;
          if (moved || !files?.length) return false;
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
          uploadFiles(view, [...files], view.state.doc.resolve(pos));
          return true;
        },
      },
    }),
  ],
});
