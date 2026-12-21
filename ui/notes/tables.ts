import { Extension, type Editor as Tiptap, type JSONContent, type MarkdownRendererHelpers, type MarkdownToken, type MarkdownParseHelpers } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow, TableView, renderTableToMarkdown } from "@tiptap/extension-table";
import type { Node as Block } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// A table whose every cell is one line of text is written as a GFM pipe table. Once a cell holds anything else (more
// than one paragraph, a list, a card, a code block, a line break) or cells are merged, the whole table is written as
// HTML with each cell's markdown between blank lines, the form GitHub renders:
//
// <table>
// <tr>
// <td>
//
// - a list
//
// </td>
// </tr>
// </table>
//
// Every tag stands on its own line, so a cell is a run of lines of its own and edits to two cells never touch one line.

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

type Align = "left" | "center" | "right";
type Cell = { header: boolean; attrs: { align?: Align; colspan?: number; rowspan?: number }; tokens: MarkdownToken[] };
type HtmlTable = MarkdownToken & { rows: Cell[][]; width: number | null };
const ALIGNS = ["left", "center", "right"];
const align = (a: unknown) => (ALIGNS.includes(a as string) ? (a as Align) : undefined);

/** A cell that a pipe table can hold: one paragraph of text with no line break, spanning one column and one row. */
function oneLine(cell: JSONContent) {
  const [only, ...rest] = cell.content ?? [];
  const spans = (cell.attrs?.colspan ?? 1) > 1 || (cell.attrs?.rowspan ?? 1) > 1;
  return !rest.length && !spans && (!only || (only.type === "paragraph" && !only.content?.some((n) => n.type === "hardBreak")));
}

/** A pipe table holds one header row on top, one line of text per cell, one alignment per column, at the column's width. */
const piped = (table: JSONContent) =>
  !table.attrs?.width &&
  table.content?.every(
    (row, r) =>
      row.content?.length === table.content![0]!.content?.length &&
      row.content?.every((cell, c) => (cell.type === "tableHeader") === !r && oneLine(cell) && align(cell.attrs?.align) === align(table.content![0]!.content![c]!.attrs?.align)),
  );

function renderHtmlTable(node: JSONContent, h: MarkdownRendererHelpers) {
  const width = Number(node.attrs?.width) || 0;
  const lines = [width > 0 ? `<table width="${Math.round(width)}">` : "<table>"];
  for (const row of node.content ?? []) {
    lines.push("<tr>");
    for (const cell of row.content ?? []) {
      const tag = cell.type === "tableHeader" ? "th" : "td";
      const { align: a, colspan, rowspan } = cell.attrs ?? {};
      const attrs = [align(a) && `align="${a}"`, colspan > 1 && `colspan="${colspan}"`, rowspan > 1 && `rowspan="${rowspan}"`].filter(Boolean).join(" ");
      const open = `<${tag}${attrs ? ` ${attrs}` : ""}>`;
      const body = (cell.content ?? [])
        .map((child, i) => (child.type === "paragraph" && !child.content?.length ? "&nbsp;" : (h.renderChild?.(child, i) ?? h.renderChildren([child])).replace(/\s+$/, "")))
        .join("\n\n");
      // One empty line is an empty cell; more than one keeps its blank lines.
      const empty = (cell.content?.length ?? 0) <= 1 && !body.replace(/&nbsp;/g, "").trim();
      lines.push(empty ? `${open}</${tag}>` : `${open}\n\n${body}\n\n</${tag}>`);
    }
    lines.push("</tr>");
  }
  lines.push("</table>");
  return lines.join("\n");
}

// A code fence, also one opened inside a list item or a quote ("- ```", "> ```", indented under a list).
// The table's own tag, with the width it was widened to if any.
const TABLE = /^ {0,3}<table(?: width="([1-9]\d{2,4})")?>\s*$/i;
const FENCE = /^\s*(?:(?:[-*+]|\d+[.)])\s+|>\s*)*(`{3,}|~{3,})/;
const ATTR = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/g;

/**
 * Reads an HTML table written as above: every tag on a line of its own (a cell may also open and close on one line), the
 * markdown between them taken as the cell's blocks. Anything else returns undefined and is kept as raw HTML.
 */
function tokenizeHtmlTable(src: string, blockTokens: (src: string) => MarkdownToken[]): HtmlTable | undefined {
  // Marked asks at every block: anything not opening a table is turned down before the rest of the page is split.
  const open = TABLE.exec(src.slice(0, src.indexOf("\n") + 1 || undefined));
  if (!open) return undefined;
  const lines = src.split("\n");
  const rows: Cell[][] = [];
  let row: Cell[] | undefined;
  let cell: { header: boolean; attrs: Cell["attrs"]; lines: string[] } | undefined;
  let fence: string | undefined;
  let nested = 0; // tables inside the open cell
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const t = line.trim();
    if (cell) {
      if (fence) {
        // A fence closes on a line of its own character, at least as long.
        const close = t.replace(/^(>\s*)+/, "");
        if (/^(`+|~+)$/.test(close) && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
      } else if (FENCE.test(line)) {
        const [whole, marker] = FENCE.exec(line)!;
        // A backtick fence's info string has no backtick, so "```a`b``c```" is inline code, not a fence.
        if (marker![0] === "~" || !line.slice(whole.length).includes("`")) fence = marker;
      }
      else if (TABLE.test(t)) nested++;
      else if (/^<\/table>$/i.test(t) && nested) nested--;
      else if (!nested && new RegExp(`^</${cell.header ? "th" : "td"}>$`, "i").test(t)) {
        row!.push({ header: cell.header, attrs: cell.attrs, tokens: blockTokens(cell.lines.join("\n").trim()) });
        cell = undefined;
        continue;
      }
      cell.lines.push(line);
      continue;
    }
    if (!t || /^<\/?(thead|tbody|tfoot)>$/i.test(t)) continue;
    if (/^<tr>$/i.test(t)) {
      if (row) return undefined;
      row = [];
    } else if (/^<\/tr>$/i.test(t)) {
      if (!row) return undefined;
      rows.push(row);
      row = undefined;
    } else if (/^<\/table>$/i.test(t)) {
      if (row || !rows.length || !rows[0]!.length) return undefined;
      const end = lines.slice(0, i + 1).join("\n").length;
      return { type: "htmlTable", raw: src.slice(0, end) + (src[end] === "\n" ? "\n" : ""), rows, width: open[1] ? Number(open[1]) : null };
    } else {
      const tag = /^<(td|th)((?:\s+[^>]*)?)>(.*)$/i.exec(t);
      if (!row || !tag) return undefined;
      const header = tag[1]!.toLowerCase() === "th";
      const attrs: Cell["attrs"] = {};
      // Only what the table node keeps: any other attribute (a style, a class) leaves the table as raw HTML, so a save never drops it.
      if (tag[2]!.replace(ATTR, "").trim()) return undefined;
      for (const [, name, ...values] of tag[2]!.matchAll(ATTR)) {
        const value = values.find((v) => v !== undefined)!;
        if (name === "align" && align(value)) attrs.align = align(value);
        else if ((name === "colspan" || name === "rowspan") && /^[1-9]\d{0,2}$/.test(value)) attrs[name] = Number(value);
        else return undefined;
      }
      const rest = tag[3]!;
      const close = new RegExp(`</${tag[1]}>$`, "i");
      if (close.test(rest)) row.push({ header, attrs, tokens: blockTokens(rest.replace(close, "").trim()) });
      else cell = { header, attrs, lines: rest.trim() ? [rest] : [] };
    }
  }
  return undefined;
}

/** The cell's blocks. The paragraph parser hands back a picture alone on its line bare; here it keeps its paragraph. */
const cellNode = (h: MarkdownParseHelpers, header: boolean, attrs: Record<string, unknown>, content: JSONContent[]) =>
  h.createNode(
    header ? "tableHeader" : "tableCell",
    attrs,
    content.length ? content.map((n) => (n.type === "markdownImage" ? { type: "paragraph", content: [n] } : n)) : [{ type: "paragraph" }],
  );

/** The HTML table form, read into the same table node a pipe table becomes. */
const htmlTables = Extension.create({
  name: "htmlTable",
  markdownTokenName: "htmlTable",
  markdownTokenizer: {
    name: "htmlTable",
    level: "block",
    start: (src: string) => src.search(/^ {0,3}<table[ >]/im),
    tokenize: (src, _tokens, helper) => tokenizeHtmlTable(src, helper.blockTokens),
  },
  parseMarkdown: (token, h) =>
    h.createNode(
      "table",
      (token as HtmlTable).width ? { width: (token as HtmlTable).width } : {},
      (token as HtmlTable).rows.map((row) =>
        h.createNode(
          "tableRow",
          {},
          row.map((cell) => cellNode(h, cell.header, cell.attrs, h.parseBlockChildren!(cell.tokens))),
        ),
      ),
    ),
});

type PipeCell = { tokens: MarkdownToken[]; align?: string | null };
const BR = /^<br\s*\/?>$/i;

/** A pipe table's cell: a <br> (what a line break was once written as) starts a new paragraph. */
function pipeCell(h: MarkdownParseHelpers, header: boolean, cell: PipeCell, alignment: string | null | undefined) {
  const lines: MarkdownToken[][] = [[]];
  for (const token of cell.tokens) {
    if (token.type === "html" && BR.test((token.raw ?? "").trim())) lines.push([]);
    else lines.at(-1)!.push(token);
  }
  const a = align(alignment ?? cell.align);
  return cellNode(h, header, a ? { align: a } : {}, lines.map((tokens) => ({ type: "paragraph", content: h.parseInline(tokens) })));
}

/** A click in a cell below its last block (a row made tall by its neighbour) puts the caret at the end of that cell, not in the cell beside it. */
const cellClicks = Extension.create({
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

export const tables = [
  Table.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        width: { default: null, parseHTML: (el) => Number(el.getAttribute("width")) || null, renderHTML: (a) => (a.width ? { width: a.width } : {}) },
      };
    },
    parseMarkdown: (token, h) => {
      const { header, rows, align: aligns = [] } = token as MarkdownToken & { header?: PipeCell[]; rows?: PipeCell[][]; align?: (string | null)[] };
      const rowNode = (cells: PipeCell[], isHeader: boolean) => h.createNode("tableRow", {}, cells.map((c, i) => pipeCell(h, isHeader, c, aligns[i])));
      return h.createNode("table", {}, [...(header?.length ? [rowNode(header, true)] : []), ...(rows ?? []).map((r) => rowNode(r, false))]);
    },
    // The stock renderer pads a table with blank lines the block join already adds.
    renderMarkdown: (node, h) => (piped(node) ? renderTableToMarkdown(node, h).trim() : renderHtmlTable(node, h)),
  }).configure({ View: TableBox }),
  htmlTables,
  cellClicks,
  TableRow,
  TableHeader,
  TableCell,
];
