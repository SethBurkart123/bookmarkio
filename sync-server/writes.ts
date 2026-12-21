import type { Database } from "bun:sqlite";
import { editText, textDocument } from "./text";
import { normalise, quickLink } from "./url";
import { fetchTitle } from "./title";
import { documentRevision } from "./library";
import { isDatabase } from "./page-model";

type Entity = "bookmark" | "page";
type Fields = Record<string, unknown>;
type Change = { entity: Entity; id: string; field: string; value: unknown; stamp: string };
const relay = "00000000-0000-4000-8000-000000000001";

export class WriteError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function relayStamp(latest?: string | null) {
  const clock = Math.max(Date.now(), Number(latest?.slice(0, 16) ?? 0) + 1);
  if (!Number.isSafeInteger(clock)) throw new WriteError(409, "Entity clock is out of range");
  return String(clock).padStart(16, "0") + "-" + relay;
}

function string(value: unknown, name: string, max = 8192) {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new WriteError(400, "Invalid " + name);
  return value;
}

function names(value: unknown, name: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 256) throw new WriteError(400, "Invalid " + name);
  return value.map(v => {
    const item = string(v, name, 1024).trim();
    if (!item) throw new WriteError(400, "Empty " + name);
    return item;
  });
}

function parseUrl(value: unknown) {
  const url = URL.parse(string(value, "URL"));
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new WriteError(400, "Enter an HTTP or HTTPS URL without credentials");
  return url;
}

function setText(fields: Fields, changes: Fields, name: string, value: unknown, base: unknown, creating: boolean, checked = false) {
  const next = string(value, name, 1_000_000);
  const doc = textDocument(fields, name);
  try {
    const hasUpdates = Object.keys(fields).some(key => key.startsWith(name + ":"));
    const current = hasUpdates ? doc.getText("body").toString() : String(fields[name] ?? "");
    if (current === next && (hasUpdates || fields[name] !== undefined)) return;
    if (!checked && (!creating || current) && current !== base)
      throw new WriteError(409, "The " + name + " changed. Reload it before applying your edit.");
    changes[name + ":" + relay] = editText(doc, next);
  } finally {
    doc.destroy();
  }
}

export function createWriter(db: Database, validate: (c: Change) => void, writeChange: (owner: number, c: Change) => void) {
  const rows = db.query<{ field: string; value: string; stamp: string; seq: number }, [number, string, string]>(
    "SELECT field,value,stamp,seq FROM changes WHERE owner=? AND entity=? AND id=?",
  );
  const live = db.query("SELECT 1 FROM changes WHERE owner=? AND entity=? AND id=? AND field='$alive' AND value='true'");
  const lastPosition = db.query<{ n: number }, [number, string | null]>(`
    SELECT coalesce(max(CAST(pos.value AS REAL)),0) AS n FROM changes pos
    JOIN changes alive USING(owner,entity,id) LEFT JOIN changes parent ON parent.owner=pos.owner
      AND parent.entity=pos.entity AND parent.id=pos.id AND parent.field='parentId'
    WHERE pos.owner=? AND pos.entity='page' AND pos.field='position' AND alive.field='$alive'
      AND alive.value='true' AND json_extract(parent.value,'$') IS ?`);

  const matchingUrl = db.query<{ id: string }, [number, string, string, string]>(`
    SELECT u.id FROM changes u JOIN changes alive USING(owner,entity,id)
    WHERE u.owner=? AND u.entity='bookmark' AND u.field='url' AND u.value IN (?,?)
      AND alive.field='$alive' AND alive.value='true' ORDER BY (u.id=?) DESC,u.id LIMIT 1`);
  const pluginAccount = db.query<{ account: string }, [number, string]>(`
    SELECT json_extract(a.value,'$') AS account FROM changes p JOIN changes a USING(owner,entity,id)
    JOIN changes alive USING(owner,entity,id) WHERE p.owner=? AND p.entity='bookmark' AND p.field='plugin'
      AND p.value=? AND a.field='accountId' AND alive.field='$alive' AND alive.value='true'
    ORDER BY a.stamp DESC,a.id LIMIT 1`);

  function bookmarkId(owner: number, url: URL, link: ReturnType<typeof quickLink>) {
    const id = "bookmark:" + JSON.stringify([link.plugin, link.externalId]);
    if (live.get(owner, "bookmark", id)) return id;
    return matchingUrl.get(owner, JSON.stringify(normalise(url)), JSON.stringify(link.url), id)?.id ?? id;
  }

  const update = db.transaction((owner: number, entity: Entity, requested: string | null, data: Fields, fallbackTitle?: string) => {
    const creating = requested === null;
    const url = creating && entity === "bookmark" ? parseUrl(data.url) : undefined;
    const link = url && quickLink(url);
    const id = requested ?? (link && url ? bookmarkId(owner, url, link) : crypto.randomUUID());
    const existing = rows.all(owner, entity, id);
    const fields: Fields = Object.fromEntries(existing.map(r => [r.field, JSON.parse(r.value)]));
    if (!creating && fields.$alive !== true) throw new WriteError(404, "Unknown " + entity);
    const changes: Fields = {};
    const now = new Date().toISOString();
    if (entity === "bookmark") {
      if (link) {
        if (fields.$alive !== true) {
          const account = pluginAccount.get(owner, JSON.stringify(link.plugin))?.account ?? link.plugin;
          Object.assign(changes, {
            ...link, $alive: true, accountId: account, sourceId: account + ":" + link.externalId,
            title: fallbackTitle || new URL(link.url).hostname, savedAt: now, text: "", attachments: link.attachments ?? [],
          });
          if (link.plugin !== "web") changes.partial = true;
        }
        const account = changes.accountId ?? fields.accountId;
        const plugin = changes.plugin ?? fields.plugin;
        changes["collection:Added"] = true;
        changes["filing:" + JSON.stringify([account, plugin, "Added", []])] = true;
        if (data.title !== undefined) changes.title = string(data.title, "title");
      }
      if (data.archived !== undefined) {
        if (typeof data.archived !== "boolean") throw new WriteError(400, "Invalid archive status");
        changes.archived = data.archived;
      }
      for (const tag of names(creating ? data.tags : data.addTags, "tags")) changes["tag:" + tag] = true;
      for (const tag of names(data.removeTags, "tags")) changes["tag:" + tag] = null;
      if (data.note !== undefined) setText(fields, changes, "note", data.note, data.baseNote, creating);
    } else {
      if (data.revision !== undefined && data.revision !== documentRevision(existing))
        throw new WriteError(409, "The page changed. Reload it before applying your edit.");
      if (creating) {
        if (data.kind !== undefined && data.kind !== "folder" && data.kind !== "database") throw new WriteError(400, "Invalid page kind");
        Object.assign(changes, { $alive: true, createdAt: now, title: "" });
        if (data.kind) changes.kind = data.kind;
        if (data.kind === "database" && data.database === undefined)
          data.database = { sources: [], items: [], properties: [], values: {}, views: [{ id: crypto.randomUUID(), name: "Table", layout: "table" }] };
      }
      if (creating || data.parentId !== undefined) {
        const parent = data.parentId == null ? null : string(data.parentId, "parent");
        if (parent !== null && !live.get(owner, "page", parent)) throw new WriteError(400, "Unknown parent page");
        const seen = new Set([id]);
        let ancestor = parent;
        while (ancestor !== null) {
          if (seen.has(ancestor)) throw new WriteError(400, "A page cannot move under itself");
          seen.add(ancestor);
          const row = db.query<{ parent: string | null }, [number, string]>(
            "SELECT value->>'$' AS parent FROM changes WHERE owner=? AND entity='page' AND id=? AND field='parentId'"
          ).get(owner, ancestor);
          ancestor = row?.parent ?? null;
        }
        if (creating || parent !== (fields.parentId ?? null)) {
          changes.parentId = parent;
          changes.position = lastPosition.get(owner, parent)!.n + 1;
        }
      }
      if (data.position !== undefined) {
        if (typeof data.position !== "number" || !Number.isFinite(data.position) || Math.abs(data.position) > 1e9)
          throw new WriteError(400, "Invalid page position");
        changes.position = data.position;
      }
      if (data.icon !== undefined) changes.icon = data.icon === null ? null : string(data.icon, "icon", 32);
      if (data.private !== undefined) {
        if (typeof data.private !== "boolean") throw new WriteError(400, "Invalid page privacy flag");
        changes.private = data.private || null;
      }
      if (data.title !== undefined) {
        if (data.baseTitle !== undefined && data.baseTitle !== fields.title && data.title !== fields.title)
          throw new WriteError(409, "The page title changed.");
        changes.title = string(data.title, "title", 500);
      }
      if (creating || data.markdown !== undefined) {
        if ((changes.kind ?? fields.kind) === "folder" && data.markdown) throw new WriteError(400, "A folder has no document");
        setText(fields, changes, "markdown", creating ? data.markdown ?? "" : data.markdown, data.baseMarkdown, creating, data.revision !== undefined);
      }
      if (data.database !== undefined) {
        if ((changes.kind ?? fields.kind) !== "database") throw new WriteError(400, "Only a database has a database");
        const db = data.database as Record<string, unknown> | null;
        if (!isDatabase(db)) throw new WriteError(400, "Invalid database");
        const at = existing.find((r) => r.field === "database")?.seq ?? 0;
        if (data.databaseRevision !== undefined && data.databaseRevision !== at)
          throw new WriteError(409, "The database changed. Reload it before applying your edit.");
        if (JSON.stringify(db).length > 4_000_000) throw new WriteError(400, "Database too large");
        changes.database = db;
      }
      if (Object.entries(changes).some(([k,v]) => fields[k] !== v)) changes.updatedAt = now;
    }
    const stamp = relayStamp(existing.reduce((max, r) => r.stamp > max ? r.stamp : max, ""));
    // An edit made here was made on the relay's own copy, so it holds that copy's edits; see src/device-sync/replica.ts.
    if (changes.database) {
      const { edits: held, ...was } = (fields.database ?? {}) as Record<string, unknown>;
      const { edits: _, ...now } = changes.database as Record<string, unknown>;
      if (JSON.stringify(was) === JSON.stringify(now)) delete changes.database;
      else changes.database = { ...now, edits: [...(Array.isArray(held) ? held : []), stamp].slice(-200) };
    }
    for (const [field,value] of Object.entries(changes)) {
      if (JSON.stringify(fields[field] ?? null) === JSON.stringify(value)) continue;
      const c = { entity, id, field, stamp, value };
      validate(c);
      writeChange(owner,c);
    }
    return { id };
  }).immediate;

  return async (owner: number, entity: Entity, id: string | null, data: Fields) => {
    let title: string | undefined;
    if (entity === "bookmark" && id === null && !data.title) {
      const url = parseUrl(data.url);
      if (!live.get(owner, entity, bookmarkId(owner, url, quickLink(url)))) title = await fetchTitle(url.href);
    }
    return update(owner, entity, id, data, title);
  };
}
