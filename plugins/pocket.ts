import { csvRows, definePlugin, exportFiles, platformLink, type Handoff } from "bookmarkio";
import { parseHTML } from "linkedom";

function* csvRecords(contents: string, required: string[]): Generator<Record<string, string>> {
  const rows = csvRows(contents);
  const header = rows.next().value;
  if (!header || !required.every((column) => header.includes(column)))
    throw new Error(`Expected a CSV export with columns ${required.join(", ")}`);
  for (const row of rows) {
    if (row.every((field) => !field)) continue;
    yield Object.fromEntries(header.map((key, i) => [key, row[i] ?? ""]));
  }
}

function savedLink(url: string, title: string, status: string, seconds: string, tags: string[]): Handoff | undefined {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return;
  const date = new Date(Number(seconds) * 1000);
  return {
    handoff: true,
    url,
    title: title || undefined,
    folder: [status.toLowerCase() === "unread" ? "Unread" : status.match(/archiv|history/i) ? "Archive" : status].filter(Boolean),
    tags: tags.map((tag) => tag.trim()).filter(Boolean),
    savedAt: seconds && Number.isFinite(date.getTime()) ? date.toISOString() : undefined,
  };
}

export default definePlugin({
  id: "pocket",
  name: "Pocket",
  site: "https://getpocket.com/",
  async *importFile(name, file) {
    for await (const part of exportFiles(
      file,
      (path) => /(?:^|\/)part_\d+\.csv$/i.test(path) || /(?:^|\/)ril_export\.html?$/i.test(path) || (!/\.zip$/i.test(name) && /\.(csv|html?)$/i.test(path)),
    )) {
      const content = await part.text();
      if (/\.html?$/i.test(part.name)) {
        const { document } = parseHTML(content);
        if (!document.querySelector("h1 + ul")) throw new Error("Expected a Pocket HTML export with saved or archived links");
        for (const heading of document.querySelectorAll("h1")) {
          const group = heading.nextElementSibling;
          if (group?.tagName !== "UL") continue;
          for (const anchor of group.querySelectorAll("li a[href]")) {
            const item = savedLink(
              anchor.getAttribute("href")!,
              anchor.textContent.trim(),
              heading.textContent.trim(),
              anchor.getAttribute("time_added") ?? "",
              (anchor.getAttribute("tags") ?? "").split(","),
            );
            if (item) yield item;
          }
        }
      } else {
        for (const row of csvRecords(content, ["url", "status", "time_added"])) {
          const item = savedLink(row.url!, row.title ?? "", row.status!, row.time_added!, (row.tags ?? "").split("|"));
          if (item) yield item;
        }
      }
    }
  },
  ...platformLink("Pocket", (url) => (/^(?:www\.)?getpocket\.com$/.test(url.hostname) && /^\/(?:read|explore\/item)\//.test(url.pathname) ? "Pocket article" : undefined)),
});
