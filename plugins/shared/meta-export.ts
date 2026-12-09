import { type Handoff, type Plugin } from "../../src/contracts";
import { exportFiles } from "./export-files";

export function metaExport(id: string, name: string, members: RegExp, read: (data: unknown) => Iterable<Handoff>): Plugin {
  return {
    id, name, site: `https://www.${id}.com/`,
    async *importFile(_name, file) {
      for await (const member of exportFiles(file, path => members.test(path))) {
        yield* read(JSON.parse(await member.text()));
      }
    },
    render: b => ({ kind: "text", text: b.title ?? b.url, action: { kind: "link", url: b.url } }),
  };
}

// Some Meta exports encode Unicode strings as their individual UTF-8 bytes.
export function metaText(s?: string) {
  if (!s || !/[^\x00-\x7f]/.test(s) || /[^\x00-\xff]/.test(s)) return s;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, c => c.charCodeAt(0))); }
  catch { return s; }
}

export function* savedLink(href?: string, title?: string, seconds?: number, folder?: string) {
  const url = href && URL.parse(href);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return;
  const date = seconds === undefined ? undefined : new Date(seconds * 1000);
  yield { handoff: true as const, url: url.href, title: metaText(title), folder: folder ? [metaText(folder)!] : undefined,
    savedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined };
}
