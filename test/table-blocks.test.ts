import { describe, expect, test } from "bun:test";
import { getSchema, Node, type JSONContent } from "@tiptap/core";
import { HardBreak } from "@tiptap/extension-hard-break";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { MarkdownManager } from "@tiptap/markdown";
import { Node as PMNode } from "@tiptap/pm/model";
import { StarterKit } from "@tiptap/starter-kit";
import { Marked } from "marked";
import * as Y from "yjs";
import { excerpt } from "../sync-server/page-model.ts";
import { editText } from "../sync-server/text.ts";
import { raw } from "../ui/notes/raw.ts";
import { tables } from "../ui/notes/tables.ts";

// A bookmark card as the editor writes it: `![[id]]` alone on its line.
const Card = Node.create({
  name: "bookmarkEmbed",
  group: "block",
  atom: true,
  addAttributes: () => ({ id: { default: "" } }),
  markdownTokenizer: {
    name: "bookmarkEmbed",
    level: "block",
    start: (src: string) => src.search(/^!\[\[/m),
    tokenize: (src: string) => {
      const m = /^!\[\[([^\]\s|]+)\]\][^\S\n]*(?:\n+|$)/.exec(src);
      return m ? { type: "bookmarkEmbed", raw: m[0], id: m[1] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: "bookmarkEmbed", attrs: { id: token.id } }),
  renderMarkdown: (node) => `![[${node.attrs?.id}]]`,
});

// The editor's own extensions, less the ones that need a browser.
const extensions = [
  StarterKit.configure({ heading: { levels: [1, 2, 3] }, hardBreak: false }),
  HardBreak.extend({ renderMarkdown: (_node, _helpers, ctx) => (ctx.parentType === "heading" ? " " : "\n") }),
  TaskList,
  TaskItem.configure({ nested: true }),
  ...tables,
  ...raw,
  Card,
];
const schema = getSchema(extensions);
const md = new MarkdownManager({ marked: new Marked({ breaks: true }) as never, extensions });

/** Parses markdown into a document the schema accepts (throws otherwise). */
function parse(markdown: string): JSONContent {
  const json = md.parse(markdown);
  PMNode.fromJSON(schema, json).check();
  return json;
}
const serialize = (doc: JSONContent) => md.serialize(doc);

const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content: content.length ? content : undefined });
const text = (t: string, marks?: string[]): JSONContent => ({ type: "text", text: t, ...(marks ? { marks: marks.map((type) => ({ type })) } : {}) });
const cell = (...content: JSONContent[]): JSONContent => ({ type: "tableCell", content });
const head = (...content: JSONContent[]): JSONContent => ({ type: "tableHeader", content });
const row = (...cells: JSONContent[]): JSONContent => ({ type: "tableRow", content: cells });
const table = (...rows: JSONContent[]): JSONContent => ({ type: "table", content: rows });
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
const list = (...items: string[]): JSONContent => ({ type: "bulletList", content: items.map((i) => ({ type: "listItem", content: [p(text(i))] })) });

/** Strips attributes left at their defaults, so documents compare by what they hold. */
function shape(node: JSONContent): unknown {
  const attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).filter(([k, v]) => v !== null && v !== undefined && !(k === "colspan" && v === 1) && !(k === "rowspan" && v === 1)));
  return { type: node.type, ...(node.text ? { text: node.text } : {}), ...(Object.keys(attrs).length ? { attrs } : {}), ...(node.marks?.length ? { marks: node.marks.map((m) => m.type) } : {}), ...(node.content?.length ? { content: node.content.map(shape) } : {}) };
}

/** Writes doc, reads it back, writes it again: the document and the markdown both hold. */
function roundTrip(d: JSONContent) {
  const once = serialize(d);
  const back = parse(once);
  expect(shape(back)).toEqual(shape(d));
  expect(serialize(back)).toBe(once);
  return once;
}

const nameNotes = (...body: JSONContent[][]) => table(row(head(p(text("Name"))), head(p(text("Notes")))), ...body.map((cells) => row(...cells)));

describe("one line per cell", () => {
  test("stays a pipe table, written as before", () => {
    const d = doc(nameNotes([cell(p(text("Cat"))), cell(p(text("Soft", ["bold"]), text(" and small")))]));
    expect(roundTrip(d)).toBe("| Name | Notes              |\n| ---- | ------------------ |\n| Cat  | **Soft** and small |");
  });

  test("an image link stays inline in a pipe table", () => {
    const md = "| Shot |\n| --- |\n| ![cat](https://example.com/cat.png) |";
    const d = parse(md);
    expect(d.content![0]!.content![1]!.content![0]!.content![0]!.content![0]!.type).toBe("markdownImage");
    expect(serialize(d)).toContain("| ![cat](https://example.com/cat.png) |");
  });

  test("a <br> written by the old editor becomes two paragraphs, not the text <br>", () => {
    const d = parse("| a |\n| --- |\n| x<br>y |");
    expect(shape(d.content![0]!.content![1]!.content![0]!)).toEqual(shape(cell(p(text("x")), p(text("y")))));
    expect(serialize(d)).not.toContain("&lt;br&gt;");
    roundTrip(d);
  });
});

describe("blocks in cells", () => {
  const cases: [string, JSONContent[]][] = [
    ["a bulleted list", [list("one", "two")]],
    ["a numbered list", [{ type: "orderedList", content: [{ type: "listItem", content: [p(text("first"))] }] }]],
    ["a to-do list", [{ type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p(text("done"))] }, { type: "taskItem", attrs: { checked: false }, content: [p(text("not yet"))] }] }]],
    ["two paragraphs", [p(text("first")), p(text("second"))]],
    ["an empty line between paragraphs", [p(text("first")), p(), p(text("third"))]],
    ["a line break", [p(text("up"), { type: "hardBreak" }, text("down"))]],
    ["a heading", [{ type: "heading", attrs: { level: 2 }, content: [text("Title")] }, p(text("body"))]],
    ["a quote", [{ type: "blockquote", content: [p(text("said"))] }]],
    ["a divider", [p(text("above")), { type: "horizontalRule" }, p(text("below"))]],
    ["a bookmark card", [{ type: "bookmarkEmbed", attrs: { id: "b1" } }]],
    ["a card between paragraphs", [p(text("see")), { type: "bookmarkEmbed", attrs: { id: "b1" } }, p(text("and"))]],
    ["a picture under a caption", [p(text("Caption")), p({ type: "markdownImage", attrs: { raw: "![](https://example.com/huge.png)", src: "https://example.com/huge.png", alt: "" } })]],
    ["a code block inside a list", [{ type: "bulletList", content: [{ type: "listItem", content: [p(text("item")), { type: "codeBlock", attrs: { language: "html" }, content: [text("<td>\n</td>\n</tr>")] }] }] }]],
    ["a code block in a nested list", [{ type: "bulletList", content: [{ type: "listItem", content: [p(text("outer")), { type: "bulletList", content: [{ type: "listItem", content: [p(text("inner")), { type: "codeBlock", attrs: { language: null }, content: [text("</td>\n</tr>")] }] }] }] }] }]],
    ["a code block inside a quote", [{ type: "blockquote", content: [{ type: "codeBlock", attrs: { language: null }, content: [text("</td>\n</table>")] }] }]],
    ["a code block", [{ type: "codeBlock", attrs: { language: "html" }, content: [text("<table>\n<tr>\n</td>\n</table>")] }]],
  ];
  for (const [name, content] of cases)
    test(name, () => {
      const md = roundTrip(doc(nameNotes([cell(p(text("Cat"))), cell(...content)])));
      expect(md.startsWith("<table>\n")).toBe(true);
    });

  test("the cell's markdown sits between blank lines, so GitHub renders it", () => {
    const md = roundTrip(doc(nameNotes([cell(p(text("Cat"))), cell(list("one", "two"))])));
    expect(md).toContain("<td>\n\n- one\n- two\n\n</td>");
    expect(md).toContain("<td>\n\nCat\n\n</td>");
  });

  test("a cell of only empty lines keeps them all", () => {
    roundTrip(doc(nameNotes([cell(p(), p()), cell(list("one"))])));
  });

  test("inline code fenced with three backticks is not a code block", () => {
    roundTrip(doc(nameNotes([cell({ type: "paragraph", content: [{ type: "text", text: "a`b``c", marks: [{ type: "code" }] }] }), cell(list("one"))])));
  });

  test("an empty cell is one line", () => {
    const md = roundTrip(doc(nameNotes([cell(p()), cell(list("one"))])));
    expect(md).toContain("<td></td>");
  });

  test("a table inside a cell", () => {
    const inner = table(row(cell(p(text("in"))), cell(list("deep"))));
    roundTrip(doc(nameNotes([cell(inner), cell(p(text("out")))])));
  });

  test("merged cells, alignment, a header column and no header row", () => {
    roundTrip(doc(table(row(cell(p(text("wide"))), cell(p(text("x")))), row({ type: "tableCell", attrs: { colspan: 2 }, content: [p(text("both"))] }))));
    roundTrip(doc(table(row({ type: "tableHeader", attrs: { rowspan: 2 }, content: [p(text("tall"))] }, cell(p(text("a")))), row(cell(p(text("b")))))));
    roundTrip(doc(table(row(head(p(text("Side"))), cell(p(text("a")))), row(head(p(text("Side"))), cell(p(text("b")))))));
    roundTrip(doc(table(row(head(p(text("L"))), { type: "tableHeader", attrs: { align: "right" }, content: [p(text("R"))] }), row(cell(list("x")), { type: "tableCell", attrs: { align: "right" }, content: [p(text("9"))] }))));
  });

  test("a widened table keeps its width, even with one line per cell", () => {
    const wide = { ...table(row(head(p(text("A")))), row(cell(p(text("1"))))), attrs: { width: 1100 } };
    const md = roundTrip(doc(wide));
    expect(md.startsWith('<table width="1100">\n')).toBe(true);
    roundTrip(doc({ ...nameNotes([cell(list("x")), cell(p(text("y")))]), attrs: { width: 960 } }));
    const inner = { ...table(row(cell(list("in")))), attrs: { width: 700 } };
    roundTrip(doc(nameNotes([cell(inner), cell(p(text("out")))])));
  });

  test("cells of one column aligned differently keep their own alignment", () => {
    const md = roundTrip(doc(table(row({ type: "tableHeader", attrs: { align: "left" }, content: [p(text("H"))] }), row({ type: "tableCell", attrs: { align: "right" }, content: [p(text("1"))] }), row(cell(p(text("2")))))));
    expect(md.startsWith("<table>")).toBe(true);
    const same = roundTrip(doc(table(row({ type: "tableHeader", attrs: { align: "center" }, content: [p(text("H"))] }), row({ type: "tableCell", attrs: { align: "center" }, content: [p(text("1"))] }))));
    expect(same.startsWith("|")).toBe(true);
  });

  test("text around the table, and two tables in a row", () => {
    const rich = nameNotes([cell(p(text("Cat"))), cell(list("one"))]);
    roundTrip(doc(p(text("before")), rich, p(text("between")), rich, rich, p(text("after"))));
  });
});

describe("hostile content", () => {
  test("emoji, right-to-left text and pipes", () => {
    const md = roundTrip(doc(nameNotes([cell(p(text("🐈‍⬛ 👨‍👩‍👧"))), cell(p(text("مرحبا بالعالم | שלום")), list("עברית"))])));
    expect(md).toContain("مرحبا بالعالم | שלום");
  });

  test("text that looks like the table's own tags", () => {
    roundTrip(doc(nameNotes([cell(p(text("</td>"))), cell(p(text("<table>")), p(text("</tr>")))])));
    roundTrip(doc(nameNotes([cell(p(text("a | b"))), cell(p(text("<br>")))])));
  });

  test("very long text and many columns", () => {
    const long = "word ".repeat(2000).trim() + " " + "x".repeat(5000);
    const cols = Array.from({ length: 40 }, (_, i) => cell(p(text(`c${i}`))));
    roundTrip(doc(table(row(...cols), row(...cols.map((c, i) => (i ? c : cell(p(text(long)), list("a"))))))));
  });

  test("a longer fence holds a shorter one, as markdown reads it", () => {
    const d = parse("<table>\n<tr>\n<td>\n\n````\n```\n</td>\n```\n````\n\n</td>\n</tr>\n</table>");
    expect(d.content![0]!.content![0]!.content![0]!.content![0]!.content![0]!.text).toBe("```\n</td>\n```");
  });

  test("HTML this form does not cover is kept as written", () => {
    for (const html of ["<table><tr><td>a</td></tr></table>", "<table>\n<tr>\n<td>\n\nopen", "<table>\n<tr>\n<td>a</td>\n</tr>\n<div>x</div>\n</table>", '<table>\n<tr>\n<td style="color: red">\n\n- a\n\n</td>\n</tr>\n</table>', '<table>\n<tr>\n<td class="x" align="left">a</td>\n</tr>\n</table>', '<table>\n<tr>\n<td align="justify">a</td>\n</tr>\n</table>', '<table width="50%">\n<tr>\n<td>a</td>\n</tr>\n</table>', '<table class="x">\n<tr>\n<td>a</td>\n</tr>\n</table>']) {
      const d = parse(html);
      expect(d.content!.some((n) => n.type === "table")).toBe(false);
      expect(serialize(d).replace(/\s+/g, "")).toBe(html.replace(/\s+/g, ""));
    }
  });

  test("a cell written on one line by hand", () => {
    const d = parse("<table>\n<tr>\n<th>Name</th>\n<td>**bold**</td>\n</tr>\n</table>");
    expect(shape(d.content![0]!)).toEqual(shape(table(row(head(p(text("Name"))), cell(p(text("bold", ["bold"])))))));
  });
});

describe("syncing", () => {
  test("two devices editing different cells at once both keep their edit", () => {
    const base = serialize(doc(nameNotes([cell(p(text("Cat"))), cell(list("one", "two"))]), p(text("after"))));
    const [a, b] = [new Y.Doc(), new Y.Doc()];
    editText(a, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); // both start from the same page
    editText(a, base.replace("Cat", "Black cat"));
    editText(b, base.replace("- two", "- two\n- three"));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const merged = a.getText("body").toString();
    expect(b.getText("body").toString()).toBe(merged);
    expect(shape(parse(merged))).toEqual(shape(doc(nameNotes([cell(p(text("Black cat"))), cell(list("one", "two", "three"))]), p(text("after")))));
  });
});

test("a page's excerpt leaves out the table's tags", () => {
  const md = serialize(doc(p(text("Intro")), nameNotes([cell(p()), cell(list("one"))])));
  expect(excerpt(md, new Map())).toBe("Intro Name Notes one");
});
