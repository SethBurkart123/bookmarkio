// The page editor's document schema and its markdown, with no DOM or React: the editor adds its views and menus on top,
// and the sync servers (embedded and standalone) use the same list to turn a page's Yjs document into markdown and back.
// A node added to the editor must be added here, or the servers drop it when they read a page.
import { Extension, Node, type Extensions } from "@tiptap/core";
import { HardBreak } from "@tiptap/extension-hard-break";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { tableSchema } from "./tables";
import { StarterKit } from "@tiptap/starter-kit";
import { encode } from "../../sync-server/page-model";

function decode(id: string) {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** A node written in markdown as `${syntax}<id>]]`, `${syntax}<id>|compact]]` for a compact view, or `${syntax}<id>|480]]` for a width; a block one only when it stands alone on its line. */
export function referenceNode(name: string, syntax: string, block: boolean) {
  const attr = `data-${name.toLowerCase()}`;
  const tag = block ? "div" : "span";
  const escaped = syntax.replace(/[![\]]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}([^\\]\\s|]+)(?:\\|(compact|\\d+))?\\]\\]${block ? "[^\\S\\n]*(?:\\n+|$)" : ""}`);
  const start = block ? new RegExp(`^${escaped}`, "m") : undefined;
  return Node.create({
    name,
    group: block ? "block" : "inline",
    inline: !block,
    atom: true,
    draggable: block,
    addAttributes: () => ({ id: { default: "", parseHTML: (el) => el.getAttribute(attr), renderHTML: (a) => ({ [attr]: a.id }) } }),
    parseHTML: () => [{ tag: `${tag}[${attr}]` }],
    renderHTML: ({ HTMLAttributes }) => [tag, HTMLAttributes],
    markdownTokenizer: {
      name,
      level: block ? "block" : "inline",
      start: (src: string) => (start ? src.search(start) : src.indexOf(syntax)),
      tokenize: (src: string) => {
        const m = pattern.exec(src);
        return m ? { type: name, raw: m[0], id: m[1], suffix: m[2] } : undefined;
      },
    },
    parseMarkdown: (token) => ({ type: name, attrs: { id: decode(token.id), view: token.suffix === "compact" ? "compact" : undefined, width: Number(token.suffix) || null } }),
    renderMarkdown: (node) => `${syntax}${encode(node.attrs?.id ?? "")}${node.attrs?.view === "compact" ? "|compact" : node.attrs?.width ? `|${node.attrs.width}` : ""}]]`,
  });
}

export const bookmarkMention = referenceNode("bookmarkMention", "[[bookmark:", false);
export const bookmarkEmbed = referenceNode("bookmarkEmbed", "![[bookmark:", true).extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      view: { default: "card", parseHTML: (el) => el.getAttribute("data-view") ?? "card", renderHTML: (a) => ({ "data-view": a.view }) },
      width: { default: null, parseHTML: (el) => Number(el.getAttribute("data-width")) || null, renderHTML: (a) => (a.width ? { "data-width": a.width } : {}) },
    };
  },
});
export const pageLink = referenceNode("pageLink", "[[page:", true);
export const pageMention = referenceNode("pageMention", "[[page:", false);

/** Inline atom chip for a creator; attrs { plugin: string; author: string }; markdown `[[creator:<plugin>:<author>]]`. */
export const creatorMention = Node.create({
  name: "creatorMention",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    plugin: { default: "", parseHTML: (el) => el.getAttribute("data-plugin"), renderHTML: (a) => ({ "data-plugin": a.plugin }) },
    author: { default: "", parseHTML: (el) => el.getAttribute("data-author"), renderHTML: (a) => ({ "data-author": a.author }) },
  }),
  parseHTML: () => [{ tag: "span[data-creator]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", { ...HTMLAttributes, "data-creator": "" }],
  markdownTokenizer: {
    name: "creatorMention",
    level: "inline",
    start: (src: string) => src.indexOf("[[creator:"),
    tokenize: (src: string) => {
      const m = /^\[\[creator:([^:\]\s]+):([^\]\s]+)\]\]/.exec(src);
      return m ? { type: "creatorMention", raw: m[0], plugin: m[1], author: m[2] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: "creatorMention", attrs: { plugin: token.plugin, author: decode(token.author) } }),
  renderMarkdown: (node) => `[[creator:${node.attrs?.plugin}:${encode(node.attrs?.author ?? "")}]]`,
});

/** Markdown the schema has no node for (an HTML block, a link definition) is kept as its source, so an edit elsewhere never deletes it. */
export const RawBlock = Node.create({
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
export const Image = Node.create({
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

export const raw = [
  RawBlock,
  Image,
  // The other block token nothing parses takes the same fallback.
  Extension.create({ name: "raw-def", markdownTokenName: "def", parseMarkdown: RawBlock.config.parseMarkdown }),
];

const DATABASE_EMBED = /^!\[\[page:([^\]\s|]+)(?:\|([^\]\s|]+))?\]\][^\S\n]*(?:\n+|$)/;
/** A database shown in a document, written `![[page:<id>]]`, or `![[page:<id>|<view id>]]` for one of its views, alone on its line. The editor adds its view. */
export const databaseEmbed = Node.create({
  name: "databaseEmbed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes: () => ({
    id: { default: "", parseHTML: (el) => el.getAttribute("data-database-embed"), renderHTML: (a) => ({ "data-database-embed": a.id }) },
    view: { default: null, parseHTML: (el) => el.getAttribute("data-view"), renderHTML: (a) => (a.view ? { "data-view": a.view } : {}) },
  }),
  parseHTML: () => [{ tag: "div[data-database-embed]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", HTMLAttributes],
  markdownTokenizer: {
    name: "databaseEmbed",
    level: "block",
    start: (src: string) => src.search(/^!\[\[page:/m),
    tokenize: (src: string) => {
      const m = DATABASE_EMBED.exec(src);
      return m ? { type: "databaseEmbed", raw: m[0], id: m[1], view: m[2] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: "databaseEmbed", attrs: { id: decode(token.id), view: token.view ? decode(token.view) : null } }),
  renderMarkdown: (node) => `![[page:${encode(node.attrs?.id ?? "")}${node.attrs?.view ? `|${encode(node.attrs.view)}` : ""}]]`,
});

/**
 * Every node and mark a page can hold, with how each reads and writes markdown. starterKit is the editor's
 * configuration of StarterKit (the server needs the same one, or a heading level or link option differs).
 */
export const starterKit = StarterKit.configure({
  heading: { levels: [1, 2, 3] },
  link: { openOnClick: false, autolink: true, linkOnPaste: true },
  hardBreak: false,
  codeBlock: { HTMLAttributes: { spellcheck: "false" } },
  // Yjs keeps the history when a page is collaborative; the editor turns this back on for bookmark notes.
  undoRedo: false,
});

/** Plain notes break lines with a single newline: breaks are written back that way, not as "  \n". A heading is one line in markdown: a break inside one is written as a space. */
export const hardBreak = HardBreak.extend({ renderMarkdown: (_node, _helpers, ctx) => (ctx.parentType === "heading" ? " " : "\n") });

/**
 * Every node and mark a page can hold: the one list the servers and the editor share. views are the editor's versions
 * of some of them (the same node with a view added), swapped in by name; an editor adds its menus and tools beside it.
 */
export function schemaExtensions(views: Extensions = []): Extensions {
  const schema: Extensions = [
    starterKit,
    hardBreak,
    TaskList,
    TaskItem.configure({ nested: true }),
    ...tableSchema,
    ...raw,
    bookmarkMention,
    bookmarkEmbed,
    pageLink,
    pageMention,
    creatorMention,
    databaseEmbed,
  ];
  const swap = new Map(views.map((view) => [view.name, view]));
  for (const name of swap.keys())
    if (!schema.some((e) => e.name === name)) throw new Error(`${name} is not in the page schema: add it here so servers can read it`);
  return schema.map((e) => swap.get(e.name) ?? e);
}
