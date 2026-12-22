import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Database as PageDatabase } from "../src/contracts";
import { textDocument } from "./text";

export type ShareTarget = { kind: "source"; plugin: string; collection: string } | { kind: "tag" | "page"; id: string };
export type PublicItem = {
  id: string; title: string; url: string; text: string; author: string; plugin: string;
  tags: string[]; savedAt: string; images: string[]; note?: string;
};
export type PublicData = { kind: ShareTarget["kind"]; title: string; items: PublicItem[]; markdown?: string };
/** The bookmarks a database's sources bring (its library queries), for a shared database page. */
export type SourceRows = (database: PageDatabase) => string[];
/** At most this many bookmark rows show on a shared database page, as in the app when a source sets no limit. */
const DATABASE_ROWS = 500;
type Fields = Record<string, unknown>;
const str = (value: unknown) => typeof value === "string" ? value : "";

function safeUrl(value: unknown) {
  const url = URL.parse(str(value));
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
}

function body(fields: Fields, name: string) {
  if (!Object.keys(fields).some(k => k.startsWith(name + ":"))) return str(fields[name]);
  const doc = textDocument(fields, name);
  try { return doc.getText("body").toString(); } finally { doc.destroy(); }
}

const reference = /(!?)\[\[(page|bookmark|creator):([^\]|]+)(?:\|[^\]]*)?\]\]/g;

/**
 * What a public page or collection shows. pageUrl, when given, decides which referenced pages the reader can follow:
 * those get a link with their title, and every other page reads as a restricted page, title hidden.
 */
export function projectShare(db: Database, owner: number, target: ShareTarget, includeNotes = false, pageUrl?: (id: string) => string | undefined,
  sourceRows?: SourceRows) {
  function fields(entity: string, id: string, filter: string): Fields {
    const rows = db.query<{ field: string; value: string }, [number, string, string]>(
      "SELECT field,value FROM changes WHERE owner=? AND entity=? AND id=? AND (" + filter + ")",
    ).all(owner, entity, id);
    return Object.fromEntries(rows.map(r => [r.field, JSON.parse(r.value)]));
  }
  const pageInfo = new Map<string, Fields>();
  function visiblePage(id: string) {
    const seen = new Set<string>();
    let cursor = id;
    while (!seen.has(cursor)) {
      seen.add(cursor);
      let page = pageInfo.get(cursor);
      if (!page) {
        page = fields("page", cursor, "field IN ('$alive','private','title','parentId','kind')");
        pageInfo.set(cursor, page);
      }
      if (page.$alive !== true || (page.private != null && page.private !== false)) return;
      if (page.parentId == null) return pageInfo.get(id);
      if (typeof page.parentId !== "string" || !page.parentId) return;
      cursor = page.parentId;
    }
  }

  const items: PublicItem[] = [], hashes = new Set<string>();
  const indices = new Map<string, number>(), notes = new Map<number, string>();
  function addBookmark(id: string) {
    if (indices.has(id)) return indices.get(id);
    const f = fields("bookmark", id, "field IN ('$alive','title','text','url','author','plugin','savedAt','attachments') OR field GLOB 'tag:*'" +
      (includeNotes ? " OR field='note' OR field GLOB 'note:*'" : ""));
    if (f.$alive !== true) return;
    const images: string[] = [];
    for (const a of Array.isArray(f.attachments) ? f.attachments : []) {
      if (a?.type === "image" && typeof a.sha256 === "string" && /^[a-f0-9]{64}$/.test(a.sha256)) {
        images.push(a.sha256);
        hashes.add(a.sha256);
      }
    }
    const url = safeUrl(f.url);
    const text = str(f.text).trim().slice(0, 800) || db.query<{ excerpt: string }, [number, string]>(
      "SELECT substr(value->>'$.markdown',1,800) AS excerpt FROM changes WHERE owner=? AND entity='bookmark' AND id=? AND field='article'",
    ).get(owner, id)?.excerpt || "";
    const index = items.length;
    items.push({
      id: createHash("sha256").update(JSON.stringify([owner,id])).digest("hex"), title: str(f.title) || text.slice(0,240) || url || "Untitled bookmark",
      text, url, author: str(f.author), plugin: str(f.plugin), savedAt: str(f.savedAt), images,
      tags: Object.keys(f).filter(k => k.startsWith("tag:") && f[k] === true).map(k => k.slice(4)),
    });
    indices.set(id, index);
    if (includeNotes) notes.set(index, body(f, "note"));
    return index;
  }

  function resolve(text: string, embed: boolean) {
    return text.replace(reference, (match: string, bang: string, kind: string, token: string) => {
      let id: string;
      try { id = decodeURIComponent(token); } catch { return "Unavailable"; }
      if (kind === "page") {
        const page = visiblePage(id);
        if (!pageUrl) return page ? str(page.title) || "Untitled page" : "Private page";
        const href = page && pageUrl(id);
        // The label is read as markdown, so brackets and markers in a title stay text.
        if (!href) return "Restricted page";
        const label = str(page.title).replace(/[[\]*_`!<>\\]/g, " ").replace(/\s+/g, " ").trim() || "Untitled page";
        return "[" + label + "](" + href + ")";
      }
      if (kind === "creator") return embed ? match : "@" + id.slice(id.indexOf(":") + 1);
      const index = embed ? addBookmark(id) : indices.get(id);
      return index === undefined ? "Unavailable bookmark" : embed ? bang + "[[item:" + index + (match.endsWith("|compact]]") ? "|compact]]" : "]]") : items[index]!.title;
    });
  }

  /**
   * A database page's bookmark rows, as cards: the ones added by hand, then what its sources bring, less those taken out.
   * Its page rows are its subpages, which the shared page lists as pages inside.
   */
  function databaseRows(id: string) {
    let value: PageDatabase | undefined;
    try {
      value = fields("page", id, "field='database'").database as PageDatabase;
    } catch {}
    if (!value || !Array.isArray(value.items)) return "";
    const removed = new Set(Array.isArray(value.removed) ? value.removed : []);
    const rows = [...new Set([...value.items, ...(sourceRows?.(value) ?? [])])].filter((b) => typeof b === "string" && !removed.has(b));
    // Compact cards keep a long database short; with notes on, full cards, since only they show a note.
    const card = includeNotes ? "]]" : "|compact]]";
    return rows.slice(0, DATABASE_ROWS).map((b) => "![[bookmark:" + encodeURIComponent(b) + card).join("\n\n");
  }

  let title: string, markdown: string | undefined;
  if (target.kind === "page") {
    const page = visiblePage(target.id);
    if (!page) return null;
    title = str(page.title) || "Untitled page";
    // A folder has no document: what it shows is its list of pages.
    markdown = page.kind === "folder" ? "" : resolve(body(fields("page", target.id, "field='markdown' OR field GLOB 'markdown:*'"), "markdown"), true);
    if (page.kind === "database") markdown = [markdown, resolve(databaseRows(target.id), true)].filter(Boolean).join("\n\n");
  } else {
    const memberQuery = "SELECT DISTINCT id FROM changes WHERE owner=? AND entity='bookmark' AND value='true' AND ";
    let ids: {id: string}[];
    if (target.kind === "source") {
      title = target.collection;
      ids = db.query<{id:string}, [number,string,string]>(memberQuery +
        "CASE WHEN field GLOB 'filing:*' THEN json_extract(substr(field,8),'$[1]')=? AND json_extract(substr(field,8),'$[2]')=? END ORDER BY id",
      ).all(owner, target.plugin, target.collection);
    } else {
      title = target.id;
      ids = db.query<{id:string}, [number,string]>(memberQuery + "field=? ORDER BY id").all(owner, "tag:" + target.id);
    }
    for (const {id} of ids) addBookmark(id);
  }
  for (const [index, note] of notes) if (note) items[index]!.note = resolve(note, false);
  if (target.kind !== "page") items.sort((a,b) => b.savedAt.localeCompare(a.savedAt) || a.title.localeCompare(b.title));
  const data: PublicData = {kind: target.kind, title, items, ...(markdown === undefined ? {} : {markdown})};
  /** One of the target's bookmarks by its own id; nothing for any other. */
  const item = (id: string): PublicItem | undefined => items[indices.get(id) ?? -1];
  return {data, hashes, item};
}
