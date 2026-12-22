import type { Database } from "bun:sqlite";
import { createLibrary } from "./library";
import { createWriter, relayStamp, WriteError } from "./writes";
import { render, catalog, timestampUrl } from "./renderers.js";
import { encode } from "./page-model";
import { suggestTags, tagSpelling, type Row } from "./tag-suggestions";
import { quickLink } from "./url";
import { fileBookmark, FILES, uploadTags } from "../src/media/upload";
import { readPdf } from "../src/media/pdf";

type Fields = Record<string, unknown>;
type Change = { entity: string; id: string; field: string; value: unknown; stamp: string };
type Blobs = { directory: (owner: number) => string; save: (owner: number, sha: string, data: Blob) => Promise<void> };
const MAX_UPLOAD = 100 * 1024 * 1024, MAX_UPLOADS = 20;
const json = (value: unknown, total?: number) => Response.json(value, { headers: {
  "cache-control": "private, no-store", ...(total === undefined ? {} : { "x-total-count": String(total) }),
} });
function string(value: unknown, max = 1024) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new WriteError(400, "Invalid text");
  return value.trim();
}
const escape = (v: unknown) => Bun.escapeHTML(typeof v === "string" ? v : "");
const platform = (id: string) => catalog.find(p => p.id === id)?.name ?? id;
function rendered(detail: Fields, view: "card" | "detail" = "detail") {
  const attachments = (Array.isArray(detail.attachments) ? detail.attachments : []).map(a => ({ ...a, path: a.sha256 }));
  const item = { ...detail, attachments, meta: detail.meta ?? {},
    ...(detail.plugin === "files" && attachments[0]?.path && { url: "/media/" + attachments[0].path }) };
  try {
    const out = render(item, view);
    if (out) return { ...item, view: out, ...(view === "card" && { article: undefined, pdf: undefined }) };
  } catch { /* Older plugin records may lack fields required by their current renderer. */ }
  const blocks: unknown[] = [];
  if (typeof detail.title === "string" && detail.title) blocks.push({ kind: "title", text: detail.title });
  if (typeof detail.text === "string" && detail.text) blocks.push({ kind: "text", content: detail.text });
  const mediaItems = attachments.filter(a => /^[a-f0-9]{64}$/.test(a.path) && (a.type === "image" || a.type === "video")).map(a => ({
    type: a.type, src: "/media/" + a.path,
  }));
  if (mediaItems.length) blocks.push({ kind: "media", items: mediaItems });
  return { ...item, view: { blocks }, ...(view === "card" && { article: undefined, pdf: undefined }) };
}

export function hostedLibrary(db: Database, library: ReturnType<typeof createLibrary>, mutate: ReturnType<typeof createWriter>,
  write: (owner: number, change: Change) => void, body: (req: Request) => Promise<Fields>, blobs: Blobs) {
  const latest = db.query<{ stamp: string }, [number,string,string]>("SELECT max(stamp) AS stamp FROM changes WHERE owner=? AND entity=? AND id=?");
  const live = db.query("SELECT 1 FROM changes WHERE owner=? AND entity=? AND id=? AND field='$alive' AND value='true'");
  const change = (owner: number, entity: string, id: string, values: Fields) => {
    const last = latest.get(owner,entity,id)?.stamp;
    const stamp = relayStamp(last);
    for (const [field,value] of Object.entries(values)) write(owner,{ entity,id,field,value,stamp });
  };
  const bookmark = (owner: number, id: string, view: "card" | "detail" = "detail") => {
    const row = library.document(owner,"bookmark",id);
    if (!row) throw new WriteError(404,"Unknown bookmark");
    return rendered(row.detail,view);
  };
  const count = (owner: number, field: "scopes" | "tags") =>
    db.query<{name:string;count:number},[number]>(`SELECT j.value name,count(*) count FROM library_items,json_each(summary,'$.${field}') j
    WHERE owner=? AND entity='bookmark' GROUP BY j.value ORDER BY name COLLATE NOCASE`).all(owner);

  const knownTags = (owner: number) => db.query<{name:string},[number,number]>(`SELECT substr(field,5) name FROM changes
    WHERE owner=? AND entity='bookmark' AND field GLOB 'tag:*' AND value='true'
    UNION SELECT id FROM changes WHERE owner=? AND entity='tag' AND field='$alive' AND value='true'`).all(owner,owner).map(row=>row.name);

  /** The bookmark the desktop would make and sync for these bytes, so either side's upload of one file is one post. */
  async function addFile(owner: number, file: File, addTags: string[], note: string | undefined) {
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of file.stream()) hash.update(chunk);
    const sha = hash.digest("hex");
    await blobs.save(owner,sha,file);
    const id = "bookmark:"+JSON.stringify([FILES,sha]);
    if (!live.get(owner,"bookmark",id)) {
      const { id: sourceId, tags: _, collections: __, attachments, ...fields } = await fileBookmark(file, (file.name || "file").slice(0,500), sha);
      const pdf = file.type === "application/pdf" ? await readPdf(sha, blobs.directory(owner)) : undefined;
      db.transaction(()=>change(owner,"bookmark",id,{
        ...fields, ...(pdf && { pdf }), $alive: true, sourceId, archived: false, attachments: [{ ...attachments[0], sha256: sha }],
        "collection:Added": true, ["filing:"+JSON.stringify([FILES,FILES,"Added",[]])]: true,
      })).immediate();
      if (addTags.length || note !== undefined) {
        const current = library.document(owner,"bookmark",id)!.detail;
        await mutate(owner,"bookmark",id,{ addTags: addTags.map(tagSpelling(knownTags(owner))), note, baseNote: "note" in current ? current.note : "" });
      }
    }
    return bookmark(owner,id);
  }
  async function upload(owner: number, req: Request) {
    // shortcut: the whole request is held in memory (Bun parses multipart no other way); parse the stream if large uploads strain the host.
    const form = await req.formData().catch(() => { throw new WriteError(400,"Send the files as a multipart upload"); });
    const files = form.getAll("file").filter((f): f is File => typeof f !== "string");
    if (!files.length) throw new WriteError(400,"Choose a file to upload");
    if (files.length > MAX_UPLOADS) throw new WriteError(400,"Upload at most "+MAX_UPLOADS+" files at once");
    const big = files.find(f => f.size > MAX_UPLOAD);
    if (big) throw new WriteError(413,big.name+" is over "+MAX_UPLOAD/1024/1024+" MB");
    const tags = uploadTags(form.getAll("tags")), note = form.get("note");
    if (tags.length > 256 || tags.some(t => t.length > 1024)) throw new WriteError(400,"Invalid tags");
    if (typeof note === "string" && (note.length > 1_000_000 || note.includes("\0"))) throw new WriteError(400,"Invalid note");
    const saved = [];
    for (const file of files) saved.push(await addFile(owner, file, tags, typeof note === "string" && note ? note : undefined));
    return json(saved);
  }

  return async (owner: number, req: Request, url: URL) => {
    const [resource, raw, action, extra] = url.pathname.slice(5).split("/");
    const qualities = resource === "bookmarks" && action === "media" && extra === "qualities" && req.method === "GET";
    if (!qualities && (extra !== undefined || (action && (resource !== "bookmarks" || req.method !== "POST" || !["clips","media"].includes(action))))) return;
    if (!["bookmarks","facets","tags","plugins","accounts","creators","search","auto-tags","files"].includes(resource ?? "")) return;
    if (raw && !["bookmarks","tags"].includes(resource!)) return;
    let id: string | undefined;
    try { id = raw && decodeURIComponent(raw); } catch { throw new WriteError(400,"Invalid URL encoding"); }
    const params = url.searchParams;
    if (req.method === "GET") {
      library.refresh.immediate(owner);
      if (resource === "bookmarks") {
        // A synced copy is the one file a device saved: there is no other height to choose here.
        if (qualities) {
          bookmark(owner,id!);
          if (!/^\d+$/.test(params.get("index") ?? "")) throw new WriteError(400,"Unknown attachment");
          return json([]);
        }
        if (id) {
          const item = bookmark(owner,id,params.get("view") === "card" ? "card" : "detail");
          return json(item);
        }
        if (!params.get("q") && !params.has("sort")) params.set("sort","posted");
        const response = library.list(owner,"bookmark",params);
        if (!response.ok) return response;
        const {items,total} = await response.json();
        return json(items.map((row: {id:string;moments?:unknown}) => ({...bookmark(owner,row.id,"card"),moments:row.moments})),total);
      }
      if (id && resource !== "bookmarks") return;
      if (resource === "accounts") {
        const accounts = db.query<{id:string;plugin:string;count:number},[number,number]>(`WITH filings AS (
          SELECT l.id bookmark, json_extract(substr(f.field,8),'$[0]') account, json_extract(substr(f.field,8),'$[1]') plugin
          FROM library_items l JOIN changes f USING(owner,entity,id) WHERE l.owner=? AND l.entity='bookmark'
          AND f.field GLOB 'filing:*' AND f.value='true'
        ), memberships AS (
          SELECT * FROM filings UNION ALL SELECT l.id,a.value->>'$',l.summary->>'$.plugin'
          FROM library_items l JOIN changes a USING(owner,entity,id) WHERE l.owner=? AND l.entity='bookmark'
          AND a.field='accountId' AND NOT EXISTS(SELECT 1 FROM filings f WHERE f.bookmark=l.id)
        ) SELECT account id,plugin,count(DISTINCT bookmark) count FROM memberships GROUP BY account,plugin ORDER BY account`);
        return json(accounts.all(owner,owner).map(a=>({...a,profile:a.id,status:"idle",enabled:false})));
      }
      if (resource === "plugins") return json(catalog);
      if (resource === "facets") {
        const scopes = count(owner,"scopes");
        const plugins = scopes.filter(s=>!s.name.includes("/")).map(s=>({id:s.name,name:platform(s.name),count:s.count,
          collections:scopes.filter(c=>c.name.startsWith(s.name+"/") && c.name.length > s.name.length+1).map(c=>({...c,name:c.name.slice(s.name.length+1)}))}));
        const tags = new Map<string,Fields>(count(owner,"tags").map(t=>[t.name,t]));
        for (const row of db.query<{id:string;field:string;value:string},[number]>(`SELECT p.id,p.field,p.value FROM changes p JOIN changes a USING(owner,entity,id)
          WHERE p.owner=? AND p.entity='tag' AND a.field='$alive' AND a.value='true' AND p.field IN ('$alive','color','icon')`).all(owner)) {
          const tag = tags.get(row.id) ?? {name:row.id,count:0};
          if (row.field !== "$alive" && row.value !== "null") tag[row.field] = JSON.parse(row.value);
          tags.set(row.id,tag);
        }
        return json({plugins,tags:[...tags.values()]});
      }
      if (resource === "creators") return json(db.query(`SELECT summary->>'$.plugin' plugin,summary->>'$.author' author,count(*) count,
        max(coalesce(m.value->>'$.author.avatar',m.value->>'$.avatar',m.value->>'$.channelAvatar',m.value->>'$.authorAvatar')) avatar
        FROM library_items l LEFT JOIN changes m ON m.owner=l.owner AND m.entity=l.entity AND m.id=l.id AND m.field='meta'
        WHERE l.owner=? AND l.entity='bookmark' AND author<>'' AND instr(lower(author),lower(?)) GROUP BY plugin,author ORDER BY count DESC,author LIMIT ?`)
        .all(owner,params.get("q") ?? "",Math.min(50,Math.max(1,Number(params.get("limit")) || 8))));
      if (resource === "auto-tags") {
        const rows = db.query<Row,[number]>(`SELECT id,summary->>'$.title' title,summary->>'$.text' text,summary->'$.tags' tags
          FROM library_items WHERE owner=? AND entity='bookmark'`).all(owner);
        const tags = db.query<{id:string},[number]>("SELECT id FROM changes WHERE owner=? AND entity='tag' AND field='$alive' AND value='true'").all(owner);
        return json(await suggestTags(rows,tags.map(t=>t.id)));
      }
      if (resource === "search") return json({engines:[{id:"fulltext",name:"Full text",enabled:true,weight:1,values:{}}],rerankers:[],semantic:{models:[]}});
      return;
    }
    if (resource === "tags" && id && ["PUT","PATCH","DELETE"].includes(req.method)) {
      const data = req.method === "DELETE" ? {} : await body(req);
      const source = string(id), target = req.method === "DELETE" ? undefined : req.method === "PATCH" ? string(data.name,256) : source;
      const style: Fields = {};
      for (const key of ["color","icon"]) if (key in data)
        style[key] = data[key] === null ? null : string(data[key],128);
      db.transaction(()=>{
        if (req.method !== "PUT") {
          const known = knownTags(owner);
          const previous = known.filter(name=>name.toLowerCase() === source.toLowerCase());
          if (!previous.length) throw new WriteError(404,"Unknown tag");
          if (target && known.some(name=>!previous.includes(name) && name.toLowerCase() === target.toLowerCase()))
            throw new WriteError(409,"A tag with that name already exists");
          for (const old of previous) {
            if (old === target) continue;
            const updated: Fields = {["tag:"+old]:null};
            if (target) {
              updated["tag:"+target] = true;
              const fields = db.query<{field:string;value:string},[number,string]>(
                "SELECT field,value FROM changes WHERE owner=? AND entity='tag' AND id=? AND field IN ('color','icon')"
              ).all(owner,old);
              for (const field of fields) if (!(field.field in style)) style[field.field] = JSON.parse(field.value);
            }
            for (const row of db.query<{id:string},[number,string]>("SELECT id FROM changes WHERE owner=? AND entity='bookmark' AND field=? AND value='true'").all(owner,"tag:"+old))
              change(owner,"bookmark",row.id,updated);
            change(owner,"tag",old,{$alive:false,color:null,icon:null});
          }
        }
        if (target) change(owner,"tag",target,{$alive:true,...style});
      }).immediate();
      return json({});
    }
    if (resource === "auto-tags" && req.method === "POST") {
      const {suggestions} = await body(req);
      if (!Array.isArray(suggestions) || suggestions.length > 100) throw new WriteError(400,"Invalid suggestions");
      let applied = 0;
      db.transaction(()=>{
        const known = new Set(knownTags(owner));
        for (const entry of suggestions) {
          const key = string(entry?.id,8192), tag = string(entry?.tag);
          if (!known.has(tag) || !live.get(owner,"bookmark",key)) continue;
          if (db.query("SELECT 1 FROM changes WHERE owner=? AND entity='bookmark' AND id=? AND field GLOB 'tag:*' AND value='true' LIMIT 1").get(owner,key)) continue;
          change(owner,"bookmark",key,{["tag:"+tag]:true});
          applied++;
        }
      }).immediate();
      return json({applied});
    }
    if (resource === "files" && req.method === "POST") return upload(owner, req);
    if (resource !== "bookmarks") return;
    if (req.method === "DELETE" && id) { bookmark(owner,id); change(owner,"bookmark",id,{$alive:false}); return json({}); }
    const data = await body(req);
    if (data.tags !== undefined || data.addTags !== undefined || data.removeTags !== undefined) {
      const spell = tagSpelling(knownTags(owner));
      for (const field of ["tags","addTags","removeTags"]) if (data[field] !== undefined) {
        const values = data[field];
        if (!Array.isArray(values) || values.length > 256) throw new WriteError(400,"Invalid tags");
        data[field] = values.map(t=>spell(string(t)));
      }
    }
    if (req.method === "POST" && id === "preview") {
      const href = URL.parse(string(data.url,8192));
      if (!href || !["http:","https:"].includes(href.protocol) || href.username || href.password) throw new WriteError(400,"Invalid URL");
      const link = quickLink(href);
      return json(rendered({...link,id:"bookmark:"+JSON.stringify([link.plugin,link.externalId]),accountId:link.plugin,
        savedAt:new Date().toISOString(),collections:[],tags:[],title:href.hostname,text:""}));
    }
    if (req.method === "POST" && !id) {
      const {id:key} = await mutate(owner,"bookmark",null,data);
      return json(bookmark(owner,key));
    }
    if (req.method === "POST" && id === "bulk") {
      if (!Array.isArray(data.ids) || !data.ids.length || data.ids.length > 10000) throw new WriteError(400,"Invalid bookmark IDs");
      const ids = [...new Set(data.ids.map(id=>string(id,8192)))];
      const values: Fields = {};
      if (data.delete === true) values.$alive = false;
      if (data.archived !== undefined) {
        if (typeof data.archived !== "boolean") throw new WriteError(400,"Invalid archive status");
        values.archived = data.archived;
      }
      for (const [key,value] of [["addTags",true],["removeTags",null]] as const) {
        const tags = data[key] ?? [];
        if (!Array.isArray(tags) || tags.length > 256) throw new WriteError(400,"Invalid tags");
        for (const tag of tags) values["tag:"+string(tag)] = value;
      }
      if (!Object.keys(values).length) throw new WriteError(400,"Missing bookmark action");
      // A post deleted on another device must not block the edit of the rest.
      return json({count:db.transaction(()=>{
        const present = ids.filter(key=>live.get(owner,"bookmark",key));
        for (const key of present) change(owner,"bookmark",key,values);
        return present.length;
      }).immediate()});
    }
    if (id && req.method === "PATCH") {
      const current = library.document(owner,"bookmark",id)?.detail;
      const patch:Fields = {...data,baseNote:data.expectedNote ?? (current && "note" in current ? current.note : "")};
      if (data.tags !== undefined) {
        if (!Array.isArray(data.tags)) throw new WriteError(400,"Invalid tags");
        const next = new Set([...data.tags,...(data.addTags as string[] ?? [])]);
        patch.addTags=[...next];
        patch.removeTags=[...(data.removeTags as string[] ?? []),...(current && "tags" in current ? current.tags.filter(t=>!next.has(t)) : [])];
      }
      await mutate(owner,"bookmark",id,patch);
      return json(bookmark(owner,id));
    }
    if (id && req.method === "POST" && action === "media") {
      const item = bookmark(owner,id), index = data.index;
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || !item.attachments[index]) throw new WriteError(400,"Unknown attachment");
      if (!item.attachments[index].path) throw new WriteError(409,"Sync the downloaded media from your desktop to play it here");
      return json(item.attachments[index]);
    }
    if (id && req.method === "POST" && action === "clips") {
      const b = library.document(owner,"bookmark",id)?.detail;
      if (!b || !("note" in b)) throw new WriteError(404,"Unknown bookmark");
      const dest = data.destination as {kind?:string;id?:string;title?:string} | undefined;
      let citation = "[[bookmark:"+encode(id)+"]]";
      if (data.seconds !== undefined) {
        if (typeof data.seconds !== "number" || !Number.isFinite(data.seconds) || data.seconds < 0) throw new WriteError(400,"Invalid timestamp");
        const t = Math.floor(data.seconds), url = URL.parse(b.url);
        if (url && ["https:","http:"].includes(url.protocol)) {
          const stamped = typeof timestampUrl === "function" ? timestampUrl(String(b.plugin), url, t) : Object.assign(new URL(url.href), { hash: "t=" + t });
          citation += " ["+Math.floor(t/60)+":"+String(t%60).padStart(2,"0")+"]("+stamped.href.replace(/[()]/g,encodeURIChar)+")";
        }
      }
      const clip = string(data.text,1_000_000).replace(/\r\n?/g,"\n").replace(/^/gm,"> ")+"\n\n"+citation;
      const append = (text:string) => text ? text+"\n\n"+clip : clip;
      if (dest?.kind === "bookmark") {
        await mutate(owner,"bookmark",id,{note:append(b.note),baseNote:b.note});
        return json({bookmark:bookmark(owner,id)});
      }
      if (dest?.kind !== "page" && dest?.kind !== "new") throw new WriteError(400,"Invalid destination");
      const page = dest.kind === "page" ? library.document(owner,"page",string(dest.id,8192))?.detail : undefined;
      if (dest.kind === "page" && (!page || !("markdown" in page))) throw new WriteError(404,"Unknown page");
      const base = page && "markdown" in page ? page.markdown : "";
      const {id:key} = await mutate(owner,"page",page?.id ?? null,{markdown:append(base),baseMarkdown:base,...(!page && {title:dest.title})});
      return json({page:library.document(owner,"page",key)?.detail});
    }
  };
}
function encodeURIChar(char: string) { return char === "(" ? "%28" : "%29"; }
