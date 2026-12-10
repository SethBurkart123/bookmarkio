import { definePlugin, type Item } from "bookmarkio";

export type Meta = {
  name: string;
  type: string;
  bytes: number;
  preview?: [number, number] | false;
};

/** Files the user uploads (POST /api/files, MCP add_file). The server makes the bookmarks; this only shows them. */
export default definePlugin<Meta>({
  id: "files",
  name: "Files",
  // A drawn first page or frame (macOS QuickLook) for all but pictures, audio (it draws only a generic note) and text (the card shows its lines).
  async enrich(b, ctx) {
    const m = b.meta;
    if (m.preview === undefined && b.attachments[0]?.type !== "image" && !m.type.startsWith("audio/") && !b.text) {
      return (await ctx.quickLook()) as Partial<Item<Meta>> | undefined;
    }
  },
  render(b, view) {
    const m = b.meta;
    return {
      blocks: [
        {
          kind: "file",
          attachment: 0,
          preview: b.attachments[1] ? 1 : undefined,
          name: m.name,
          mime: m.type,
          bytes: m.bytes,
          excerpt: b.text ? (view === "card" ? b.text.slice(0, 1000) : b.text) : undefined,
          previewSize: m.preview || undefined,
        },
      ],
    };
  },
});
