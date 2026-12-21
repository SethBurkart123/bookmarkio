// The editor's tables: the shared schema (src/collab/tables.ts) with a framed view, add bars, a width handle and cell clicks.
import { Extension, type Editor as Tiptap } from "@tiptap/core";
import { TableView } from "@tiptap/extension-table";
import type { Node as Block } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { table, tableSchema } from "../../src/collab/tables.ts";


const PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>`;

/**
 * A table in a rounded frame, with a slim "+" bar on its right edge (adds a column) and its bottom edge (adds a row), and a
 * handle on each side edge that widens it past the page's column, equally to the left and the right. The width is the
 * table's own attribute, so it saves and syncs with the page; a window too narrow for it shows it as wide as it can.
 */
class TableBox extends TableView {
  constructor(node: Block, cellMinWidth: number, view: EditorView, attrs?: Record<string, unknown>) {
    super(node, cellMinWidth, view, attrs);
    const frame = this.dom.insertBefore(document.createElement("div"), this.table);
    frame.className = "table-frame";
    frame.append(this.table);
    const width = (px: number | null) => {
      this.dom.toggleAttribute("data-wide", !!px);
      this.dom.style.setProperty("--table-width", px ? `${px}px` : "");
    };
    width(node.attrs.width);

    const editor = () => (view.dom as HTMLElement & { editor: Tiptap }).editor;
    const bar = (label: string, row: () => Element, add: "addColumnAfter" | "addRowAfter") => {
      const button = this.dom.appendChild(document.createElement("button"));
      Object.assign(button, { type: "button", className: "table-add", ariaLabel: label, contentEditable: "false", tabIndex: -1, innerHTML: PLUS });
      button.onmousedown = (event) => event.preventDefault();
      // From the row's last cell: the new column's header, or the new row's first cell, takes the caret.
      button.onclick = () => {
        const cells = row();
        const at = view.posAtDOM(cells, cells.childNodes.length);
        editor()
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

    // Dragging either side handle moves both sides; letting go saves the width shown, none when it is back to the column's.
    // A new width is a new node: the view is made again from it, so undo and other devices' changes show at once.
    const save = (px: number | null) => {
      const pos = view.posAtDOM(this.contentDOM, 0) - 1;
      const table = view.state.doc.nodeAt(pos);
      // A click with no drag (the first of a double-click) changes nothing and leaves no undo step.
      if (table?.type.name !== "table" || table.attrs.width === px) return;
      view.dispatch(view.state.tr.setNodeAttribute(pos, "width", px));
    };
    for (const side of [-1, 1]) {
      const handle = this.dom.appendChild(document.createElement("div"));
      Object.assign(handle, { className: "table-resize", contentEditable: "false", title: "Drag to widen" });
      handle.dataset.side = side < 0 ? "left" : "right";
      handle.onpointerdown = (down) => {
        if (down.button || !view.editable) return;
        down.preventDefault();
        handle.setPointerCapture(down.pointerId);
        const start = frame.getBoundingClientRect().width;
        handle.onpointermove = (move) => width(Math.round(start + 2 * side * (move.clientX - down.clientX)));
        handle.onpointerup = handle.onpointercancel = () => {
          handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
          const column = this.dom.parentElement!.getBoundingClientRect().width;
          const shown = Math.round(frame.getBoundingClientRect().width);
          save(shown > column + 8 ? shown : null);
        };
      };
      handle.ondblclick = () => view.editable && save(null);
    }
  }
}

/** A click in a cell below its last block (a row made tall by its neighbour) puts the caret at the end of that cell, not in the cell beside it. */
export const cellClicks = Extension.create({
  name: "cellClicks",
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        handleClick(view, _pos, event) {
          const cell = event.target;
          if (!(cell instanceof HTMLTableCellElement) || !view.dom.contains(cell) || !cell.lastElementChild) return false;
          if (event.clientY < cell.lastElementChild.getBoundingClientRect().bottom) return false;
          const start = view.posAtDOM(cell, 0);
          const end = view.posAtDOM(cell, cell.childNodes.length);
          const caret = TextSelection.findFrom(view.state.doc.resolve(end), -1, true);
          if (!caret || caret.from < start) return false;
          view.dispatch(view.state.tr.setSelection(caret));
          return true;
        },
      },
    }),
  ],
});

/** The shared table node with the editor's framed view; the editor passes it to schemaExtensions. */
export const tableView = table.configure({ View: TableBox });
/** The table schema as the editor runs it, with cell clicks beside it. */
export const tables = [...tableSchema.map((e) => (e.name === tableView.name ? tableView : e)), cellClicks];
