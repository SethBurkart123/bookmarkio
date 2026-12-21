import type { Schema } from "@tiptap/pm/model";

/** What a document can hold under a schema: every node and mark, with its attributes and what it may contain. */
export function schemaShape(schema: Schema) {
  const nodes = Object.fromEntries(Object.values(schema.nodes).map((n) => [n.name, {
    content: n.spec.content ?? "", group: n.spec.group ?? "", inline: !!n.spec.inline, atom: !!n.spec.atom, marks: n.spec.marks ?? null,
    attrs: Object.keys(n.spec.attrs ?? {}).sort(),
  }]));
  const marks = Object.fromEntries(Object.values(schema.marks).map((m) => [m.name, Object.keys(m.spec.attrs ?? {}).sort()]));
  return { nodes, marks };
}
