import { Extension, type JSONContent } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { type Node, Slice } from "@tiptap/pm/model";

/** Pasted and dropped HTML loses what the CSP would refuse (and what could run) before ProseMirror reads it. */
export function cleanHTML(html: string) {
  // Chromium reports CSP even while parsing an inert document, so styles and handlers are renamed out of the way first; the walk below is the real filter.
  const quiet = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, (tag) => tag.replace(/\s(?:on\w+|style)\s*=/gi, " data-style="));
  const { body } = new DOMParser().parseFromString(quiet, "text/html");
  for (const el of body.querySelectorAll("script, style, iframe, object, embed, link, meta")) el.remove();
  for (const el of body.querySelectorAll("*"))
    for (const { name } of [...el.attributes]) if (name.endsWith("style") || name.startsWith("on")) el.removeAttribute(name);
  return body;
}

// Terminals, code editors and chat apps wrap the plain text in these and nothing else.
const WRAPPERS = new Set(["div", "pre", "code", "span", "br"]);
const isWrapper = (html: string) => [...cleanHTML(html).querySelectorAll("*")].every((el) => WRAPPERS.has(el.localName) && !el.hasAttribute("data-pm-slice"));

/** Text that reads as paragraphs of unmarked text (bare URLs aside) is not Markdown. */
const isProse = (doc: JSONContent) =>
  doc.content!.every(
    (block) =>
      block.type === "paragraph" &&
      (block.content ?? []).every((n) => n.type === "hardBreak" || (n.type === "text" && (n.marks ?? []).every((m) => m.type === "link" && m.attrs?.href === n.text))),
  );

/** Pasted Markdown becomes blocks, read by the same parser that loads a page. Code blocks, Shift-paste and real HTML keep ProseMirror's own paste. */
export const pasteMarkdown = Extension.create({
  name: "pasteMarkdown",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            paste(view, event) {
              const markdown = event.clipboardData?.getData("text/markdown");
              const text = markdown || event.clipboardData?.getData("text/plain") || "";
              const html = event.clipboardData?.getData("text/html");
              // ProseMirror's own flag for Cmd/Ctrl+Shift+V.
              const literal = (view as unknown as { input: { shiftKey: boolean } }).input.shiftKey;
              if (!text || literal || view.state.selection.$from.parent.type.spec.code || (!markdown && html && !isWrapper(html))) return false;
              const doc = editor.markdown!.parse(text);
              if (isProse(doc)) return false;
              const { content } = editor.schema.nodeFromJSON(doc);
              // An edge paragraph joins the line the caret is on; any other block splits it.
              const open = (edge: Node | null) => (edge?.type.name === "paragraph" ? 1 : 0);
              const slice = new Slice(content, open(content.firstChild), open(content.lastChild));
              view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
