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

/** The document as markdown; throws when it cannot be written, so a broken page never reads as an empty one. */
export function docMarkdown(doc: Y.Doc): string {
  const fragment = doc.getXmlFragment(FRAGMENT);
  if (!fragment.length) return "";
  return jsonToMarkdown(yXmlFragmentToProsemirrorJSON(fragment) as JSONContent);
}

/**
 * Both sides' edits since base, as one text: ours and theirs each changed base in their own place (a Yjs text merge
 * of each side's one-region diff), so an old app's edit and live typing elsewhere both survive.
 */
/** The edits that turn `base` into `text`, line by line where that is cheap: [offset in base, length removed, text inserted]. */
function changes(base: string, text: string): [number, number, string][] {
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(base);
  const b = lines(text);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  // Matching lines in the middle split it into separate changes; a very large middle stays one change.
  const hunks: [number, number, number, number][] = [];
  if (n && m && n * m <= 4_000_000) {
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i * width + j] = a[head + i] === b[head + j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    let i = 0, j = 0, from: [number, number] | null = null;
    while (i < n || j < m) {
      if (i < n && j < m && a[head + i] === b[head + j]) {
        if (from) hunks.push([from[0], i, from[1], j]), (from = null);
        i++, j++;
      } else {
        from ??= [i, j];
        if (j < m && (i >= n || lcs[i * width + j + 1]! >= lcs[(i + 1) * width + j]!)) j++;
        else i++;
      }
    }
    if (from) hunks.push([from[0], n, from[1], m]);
  } else if (n || m) hunks.push([0, n, 0, m]);
  const offsets = (list: string[]) => {
    const at = [0];
    for (const line of list) at.push(at[at.length - 1]! + line.length);
    return at;
  };
  const ao = offsets(a);
  const bo = offsets(b);
  return hunks.map(([i0, i1, j0, j1]) => {
    let from = ao[head + i0]!;
    let to = ao[head + i1]!;
    let insert = text.slice(bo[head + j0]!, bo[head + j1]!);
    // Within the change, only the characters that differ.
    let p = 0;
    while (p < to - from && p < insert.length && base[from + p] === insert[p]) p++;
    let q = 0;
    while (q < to - from - p && q < insert.length - p && base[to - 1 - q] === insert[insert.length - 1 - q]) q++;
    from += p;
    to -= q;
    insert = insert.slice(p, insert.length - q);
    return [from, to - from, insert];
  });
}

export function mergeText(base: string, ours: string, theirs: string): string {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  const root = new Y.Doc();
  root.clientID = 1;
  root.getText("t").insert(0, base);
  const start = Y.encodeStateAsUpdate(root);
  const side = (text: string, id: number) => {
    const doc = new Y.Doc();
    doc.clientID = id;
    Y.applyUpdate(doc, start);
    const t = doc.getText("t");
    // Last change first, so earlier offsets still hold.
    doc.transact(() => {
      for (const [at, remove, insert] of changes(base, text).reverse()) {
        if (remove) t.delete(at, remove);
        if (insert) t.insert(at, insert);
      }
    });
    return Y.encodeStateAsUpdate(doc);
  };
  // Two inserts at the same place: text that continues a line comes before text that starts new lines.
  const startsBlock = (text: string) => {
    let a = 0;
    while (a < Math.min(base.length, text.length) && base[a] === text[a]) a++;
    return text[a] === "\n";
  };
  const [o, t] = startsBlock(ours) && !startsBlock(theirs) ? [3, 2] : [2, 3];
  Y.applyUpdate(root, side(ours, o));
  Y.applyUpdate(root, side(theirs, t));
  const merged = root.getText("t").toString();
  root.destroy();
  return merged;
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

/** Markdown as a document writes it: the same text can be written otherwise (`a_b` as `a\_b`), which is not an edit. */
export function asDocument(markdown: string): string {
  const doc = new Y.Doc();
  setDocMarkdown(doc, markdown);
  const text = docMarkdown(doc);
  doc.destroy();
  return text;
}

/** An open document's text and the page's own, each edited since they agreed on base, as one. A side with no edits gives way whole. */
export function mergeDocument(base: string, live: string, text: string): string {
  const from = asDocument(base);
  return live === from ? text : text === base ? live : mergeText(from, live, asDocument(text));
}

/** Bumped whenever the schema or the markdown reader changes what a page's first state holds. */
const SEED_VERSION = 1;
/**
 * The client id of a page's first state: a hash of what that state holds (not of the markdown, which another version
 * of the reader may read differently), so two first states share ids only when they hold the same nodes.
 */
export function seedId(pageId: string, markdown: string) {
  return Bun.hash.murmur32v3(JSON.stringify(["page-seed", SEED_VERSION, pageId, markdownToJSON(markdown)])) || 1;
}

/**
 * The first state of a page's document, the same bytes on every device and server for the same page and markdown:
 * two devices that each turn an existing page into a document while apart then merge without doubling its text.
 */
export function seedUpdate(pageId: string, markdown: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = seedId(pageId, markdown);
  prosemirrorJSONToYXmlFragment(schema, markdownToJSON(markdown), doc.getXmlFragment(FRAGMENT));
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}
