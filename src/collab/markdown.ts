// A page's body is a Yjs document holding the editor's ProseMirror tree in the XmlFragment "default". Search, links,
// excerpts, MCP tools and older apps still read markdown, so both servers convert with the editor's own schema.
import { getSchema, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node as PMNode } from "@tiptap/pm/model";
import { prosemirrorJSONToYXmlFragment, updateYFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { Marked, type marked } from "marked";
import * as Y from "yjs";
import { schemaExtensions } from "./schema";

export const FRAGMENT = "default";
const extensions = schemaExtensions();
export const schema = getSchema(extensions);
const manager = new MarkdownManager({ marked: new Marked({ breaks: true }) as unknown as typeof marked, extensions });

const EMPTY: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

/** Markdown as the editor reads it; anything the schema refuses becomes an empty page rather than an error. */
export function markdownToJSON(markdown: string): JSONContent {
  if (!markdown.trim()) return EMPTY;
  try {
    const json = manager.parse(markdown);
    PMNode.fromJSON(schema, json).check();
    return json.content?.length ? json : EMPTY;
  } catch {
    return { type: "doc", content: [{ type: "rawMarkdown", attrs: { raw: markdown } }] };
  }
}

export function jsonToMarkdown(json: JSONContent): string {
  return manager.serialize(json).replace(/\n+$/, "");
}

export function docMarkdown(doc: Y.Doc): string {
  const fragment = doc.getXmlFragment(FRAGMENT);
  if (!fragment.length) return "";
  try {
    return jsonToMarkdown(yXmlFragmentToProsemirrorJSON(fragment) as JSONContent);
  } catch (e) {
    console.warn("A page's document could not be written as markdown:", e);
    return "";
  }
}

/**
 * Makes the document read as markdown, changing only the blocks and text that differ, so carets and concurrent edits
 * elsewhere in the page survive. Used for edits that arrive as markdown: MCP tools, the hosted API, older apps.
 */
export function setDocMarkdown(doc: Y.Doc, markdown: string, origin: unknown = null) {
  const node = PMNode.fromJSON(schema, markdownToJSON(markdown));
  const fragment = doc.getXmlFragment(FRAGMENT);
  doc.transact(() => {
    if (!fragment.length) prosemirrorJSONToYXmlFragment(schema, node.toJSON(), fragment);
    else updateYFragment(doc, fragment, node, { mapping: new Map(), isOMark: new Map() });
  }, origin);
}

/**
 * The first state of a page's document, the same bytes on every device and server for the same page and markdown:
 * two devices that each turn an existing page into a document while apart then merge without doubling its text.
 */
export function seedUpdate(pageId: string, markdown: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = Bun.hash.murmur32v3(JSON.stringify(["page-seed", pageId, markdown])) || 1;
  prosemirrorJSONToYXmlFragment(schema, markdownToJSON(markdown), doc.getXmlFragment(FRAGMENT));
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}
