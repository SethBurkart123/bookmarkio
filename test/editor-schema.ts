// Prints the editor's page schema as JSON. Run in its own process by page-schema.test.ts: the editor's UI modules want a
// browser as they load, and the stand-ins below would leak into other tests if set in theirs.
import { getSchema } from "@tiptap/core";
import { parseHTML } from "linkedom";
import { schemaExtensions } from "../src/collab/schema.ts";
import { schemaShape } from "./page-schema-shape.ts";

const page = parseHTML("<!doctype html><html><head></head><body></body></html>");
const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, {
  window: Object.assign(page.window, { location: new URL("http://localhost/"), localStorage: storage, matchMedia }),
  document: page.document, location: new URL("http://localhost/"), localStorage: storage, matchMedia,
  history: { replaceState() {}, pushState() {}, state: null }, addEventListener() {}, removeEventListener() {},
});
const { pageViews } = await import("../ui/notes/views.ts");
console.log(JSON.stringify(schemaShape(getSchema(schemaExtensions(pageViews)))));
