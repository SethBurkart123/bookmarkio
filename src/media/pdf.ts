import { resolve, sep } from "node:path";
import type { Bookmark, Item } from "../contracts";
import { paths } from "../paths";

type Pdf = NonNullable<Item["pdf"]>;
const unavailable: Pdf = { status: "unavailable", text: "" };

export function savedPdf(b: Bookmark) {
  return b.attachments.find(a => a.path && (/\.pdf$/i.test(a.path) || (b.plugin === "files" && b.meta.type === "application/pdf")))?.path;
}

/** The parser runs outside the server so a damaged document cannot stall uploads or search. */
export async function readPdf(path: string, media = paths.media): Promise<Pdf> {
  const root = resolve(media);
  const file = resolve(root, path);
  if (!file.startsWith(root + sep) || Bun.file(file).size > 32 * 1024 * 1024) return unavailable;
  try {
    const proc = Bun.spawn([process.execPath, import.meta.path, file], { stdout: "pipe", stderr: "ignore", timeout: 15_000, killSignal: "SIGKILL" });
    const output = await new Response(proc.stdout).text();
    return await proc.exited === 0 ? JSON.parse(output) : unavailable;
  } catch {
    return unavailable;
  }
}

if (import.meta.main) {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(await Bun.file(process.argv[2]!).bytes(), { verbosity: 0, stopAtErrors: true });
  const pages = doc.numPages;
  const limit = 200_000;
  let text = "";
  for (let i = 1; i <= Math.min(pages, 300) && text.length < limit; i++) {
    const page = await doc.getPage(i);
    const reader = page.streamTextContent().getReader();
    while (text.length < limit) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (const item of chunk.value.items) {
        if ("str" in item) text += item.str.slice(0, limit - text.length) + (item.hasEOL ? "\n" : " ");
        if (text.length >= limit) break;
      }
    }
    await reader.cancel();
    text = text.trimEnd() + "\n";
    page.cleanup();
  }
  text = text.slice(0, limit).trim();
  const status = text ? "searchable" : pages <= 300 ? "no-text" : "unavailable";
  process.stdout.write(JSON.stringify({ text, pages, status } satisfies Pdf));
}
