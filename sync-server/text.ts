import * as Y from "yjs";

// Each device keeps its latest cumulative update. A relay can compact the other fields by timestamp
// without throwing away concurrent edits to a paragraph.
export function textDocument(fields: Record<string, unknown>, name: string) {
  const doc = new Y.Doc();
  for (const [field, value] of Object.entries(fields))
    if (field.startsWith(name + ":") && typeof value === "string") Y.applyUpdate(doc, Buffer.from(value, "base64"));
  return doc;
}

export function editText(doc: Y.Doc, value: string) {
  const text = doc.getText("body"),
    old = text.toString();
  let start = 0,
    end = 0;
  while (start < Math.min(old.length, value.length) && old[start] === value[start]) start++;
  while (end < Math.min(old.length, value.length) - start && old[old.length - 1 - end] === value[value.length - 1 - end]) end++;
  doc.transact(() => {
    if (old.length - start - end) text.delete(start, old.length - start - end);
    if (value.length - start - end) text.insert(start, value.slice(start, value.length - end));
  });
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}
