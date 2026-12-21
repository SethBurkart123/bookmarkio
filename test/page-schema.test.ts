import { describe, expect, test } from "bun:test";
import { getSchema, Node } from "@tiptap/core";
import { join } from "node:path";
import { schemaExtensions } from "../src/collab/schema.ts";
import { schemaShape } from "./page-schema-shape.ts";

describe("page schema", () => {
  test("the editor and the servers hold the same block types", async () => {
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "editor-schema.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    expect(err).toBe("");
    expect(code).toBe(0);
    const editor = JSON.parse(out);
    const server = schemaShape(getSchema(schemaExtensions()));
    expect(Object.keys(editor.nodes).sort()).toEqual(Object.keys(server.nodes).sort());
    expect(editor).toEqual(server);
    for (const name of ["table", "bookmarkMention", "bookmarkEmbed", "pageLink", "pageMention", "creatorMention", "databaseEmbed"])
      expect(server.nodes[name]).toBeDefined();
  }, 30_000);

  test("a view of a node the servers don't know is refused", () => {
    const stray = Node.create({ name: "poll", group: "block", atom: true });
    expect(() => schemaExtensions([stray])).toThrow("poll is not in the page schema");
  });
});
