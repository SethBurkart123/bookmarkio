import { Extension, Node } from "@tiptap/core";

/** Markdown the schema has no node for (an HTML block, a link definition) is kept as its source, so an edit elsewhere never deletes it. */
const RawBlock = Node.create({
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
const Image = Node.create({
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
