import type { Database } from "bun:sqlite";
import { createLibrary } from "./library";
import { createWriter, relayStamp, WriteError } from "./writes";
import { render, catalog } from "./renderers.js";
import { encode } from "./page-model";
import { suggestTags, tagSpelling, type Row } from "./tag-suggestions";
import { quickLink } from "./url";

type Fields = Record<string, unknown>;
type Change = { entity: string; id: string; field: string; value: unknown; stamp: string };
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
  const media = attachments.filter(a => /^[a-f0-9]{64}$/.test(a.path)).map(a => {
    const src = "/media/" + a.path;
    if (a.type === "image") return '<img loading="lazy" src="' + src + '" alt="">';
    if (a.type === "video") return '<video controls preload="metadata" src="' + src + '"></video>';
    return "";
  }).join("");
  const item = { ...detail, attachments, meta: detail.meta ?? {},
    ...(detail.plugin === "files" && attachments[0]?.path && {url:"/media/"+attachments[0].path}) };
  try {
    const html = render(item,view);
    if (html !== undefined) return {...item,html,...(view === "card" && {article:undefined,pdf:undefined})};
  } catch { /* Older plugin records may lack fields required by their current renderer. */ }
  return { ...item, html:
    (detail.title ? "<h3>" + escape(detail.title) + "</h3>" : "") + (detail.text ? "<p>" + escape(detail.text) + "</p>" : "") + media };
}

export function hostedLibrary(db: Database, library: ReturnType<typeof createLibrary>, mutate: ReturnType<typeof createWriter>,
  write: (owner: number, change: Change) => void, body: (req: Request) => Promise<Fields>) {
  db.exec("CREATE TABLE IF NOT EXISTS hosted_visits (owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, id TEXT NOT NULL, visited INTEGER NOT NULL, PRIMARY KEY(owner,id))");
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
  const named = db.query<{id:string;name:string}, [number,string]>(`SELECT a.id,n.value->>'$' name FROM changes a JOIN changes n USING(owner,entity,id)
    WHERE a.owner=? AND a.entity=? AND a.field='$alive' AND a.value='true' AND n.field='name' ORDER BY name COLLATE NOCASE`);
  const count = (owner: number, field: "scopes" | "tags" | "customCollections") =>
    db.query<{name:string;count:number},[number]>(`SELECT j.value name,count(*) count FROM library_items,json_each(summary,'$.${field}') j
    WHERE owner=? AND entity='bookmark' GROUP BY j.value ORDER BY name COLLATE NOCASE`).all(owner);

  const knownTags = (owner: number) => db.query<{name:string},[number,number]>(`SELECT substr(field,5) name FROM changes
    WHERE owner=? AND entity='bookmark' AND field GLOB 'tag:*' AND value='true'
    UNION SELECT id FROM changes WHERE owner=? AND entity='tag' AND field='$alive' AND value='true'`).all(owner,owner).map(row=>row.name);

  return async (owner: number, req: Request, url: URL) => {
    const [resource, raw, action, extra] = url.pathname.slice(5).split("/");
    if (extra !== undefined || (action && (resource !== "bookmarks" || req.method !== "POST" || !["clips","media"].includes(action)))) return;
    if (!["bookmarks","facets","views","tags","collections","plugins","accounts","rediscover","creators","search","auto-tags"].includes(resource ?? "")) return;
    if (raw && !["bookmarks","views","collections","tags"].includes(resource!)) return;
    let id: string | undefined;
    try { id = raw && decodeURIComponent(raw); } catch { throw new WriteError(400,"Invalid URL encoding"); }
    const params = url.searchParams;
    if (req.method === "GET") {
      library.refresh.immediate(owner);
      if (resource === "bookmarks") {
        if (id) {
          const item = bookmark(owner,id,params.get("view") === "card" ? "card" : "detail");
          if (params.get("view") === "detail") db.query("INSERT OR REPLACE INTO hosted_visits VALUES(?,?,?)").run(owner,id,Date.now());
          return json(item);
        }
        if (!params.get("q") && !params.has("sort")) params.set("sort","posted");
        const response = library.list(owner,"bookmark",params);
        if (!response.ok) return response;
        const {items,total} = await response.json();
        return json(items.map((row: {id:string;moments?:unknown}) => ({...bookmark(owner,row.id,"card"),moments:row.moments})),total);
      }
      if (id && resource !== "bookmarks") return;
      if (resource === "views") return library.handle(owner,new URL("/v1/views",url));
      if (resource === "collections") {
        const counts = new Map(count(owner,"customCollections").map(r=>[r.name,r.count]));
        return json(named.all(owner,"collection").map(r=>({...r,count:counts.get(r.id) ?? 0})));
      }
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
      if (resource === "creators") return json(db.query(`SELECT summary->>'$.plugin' plugin,summary->>'$.author' author,count(*) count,null avatar FROM library_items
        WHERE owner=? AND entity='bookmark' AND author<>'' AND instr(lower(author),lower(?)) GROUP BY plugin,author ORDER BY count DESC,author LIMIT ?`)
        .all(owner,params.get("q") ?? "",Math.min(50,Math.max(1,Number(params.get("limit")) || 8))));
      if (resource === "rediscover") {
        const now = new Date(), cutoff = now.getTime() - 30 * 86400_000, anniversary = now.toISOString().slice(5,10);
        const rows = db.query<{id:string;summary:string;since:string},[number,string,number]>(`SELECT l.id,l.summary,min(l.sort,coalesce(l.summary->>'$.createdAt',l.sort)) since
          FROM library_items l LEFT JOIN hosted_visits v USING(owner,id) WHERE l.owner=? AND l.entity='bookmark'
          AND NOT coalesce(l.summary->>'$.archived',0) AND since<? AND coalesce(v.visited,0)<?`).all(owner,new Date(cutoff).toISOString(),cutoff);
        const seed = params.get("seed") ?? now.toISOString().slice(0,10);
        return json(rows.map(r=>({...r,anniversary:r.since.slice(5,10) === anniversary,key:Bun.hash(seed+"\n"+r.id)}))
          .sort((a,b)=>Number(b.anniversary)-Number(a.anniversary) || (a.key<b.key?-1:1)).slice(0,12).map(r=>JSON.parse(r.summary)));
      }
      if (resource === "auto-tags") {
        const rows = db.query<Row,[number]>(`SELECT id,summary->>'$.title' title,summary->>'$.text' text,summary->'$.tags' tags
          FROM library_items WHERE owner=? AND entity='bookmark'`).all(owner);
        const tags = db.query<{id:string},[number]>("SELECT id FROM changes WHERE owner=? AND entity='tag' AND field='$alive' AND value='true'").all(owner);
        return json(await suggestTags(rows,tags.map(t=>t.id)));
      }
      if (resource === "search") return json({engines:[{id:"fulltext",name:"Full text",enabled:true,weight:1,values:{}}],rerankers:[],semantic:{models:[]}});
      return;
    }
    if (resource === "views" || resource === "collections") {
      const entity = resource === "views" ? "view" : "collection";
      if (id && !live.get(owner,entity,id)) throw new WriteError(404,"Unknown " + entity);
      if (req.method === "DELETE" && id) { change(owner,entity,id,{$alive:false}); return json({}); }
      if ((req.method === "POST" && !id) || (req.method === "PATCH" && id)) {
        const data = await body(req), key = id || crypto.randomUUID(), name = string(data.name,256);
        const values: Fields = {$alive:true,name};
        if (entity === "view" && !id) values.query = typeof data.query === "string" && data.query.length <= 8192 ? data.query : string(data.query,8192);
        db.transaction(()=>change(owner,entity,key,values)).immediate();
        return json(entity === "view" ? (await library.handle(owner,new URL("/v1/views",url))!.json()).find((v:{id:string})=>v.id===key) :
          { id:key,name,count:count(owner,"customCollections").find(r=>r.name===key)?.count ?? 0 });
      }
    }
    if (resource === "tags" && id && (req.method === "PUT" || req.method === "DELETE")) {
      const data = req.method === "PUT" ? await body(req) : {};
      db.transaction(()=>{
        change(owner,"tag",string(id),{$alive:req.method==="PUT",...Object.fromEntries(["color","icon"].filter(k=>k in data).map(k=>[k,data[k] === null ? null : string(data[k],128)]))});
        if (req.method === "DELETE") for (const row of db.query<{id:string},[number,string]>("SELECT id FROM changes WHERE owner=? AND entity='bookmark' AND field=? AND value='true'").all(owner,"tag:"+id))
          change(owner,"bookmark",row.id,{["tag:"+id]:null});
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
      const {id:key} = await mutate(owner,"bookmark",null,{...data,addCollections:data.collections});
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
      for (const [key,value] of [["removeCollection",null],["addCollection",true]] as const) if (data[key]) {
        const collection = string(data[key]);
        if (!live.get(owner,"collection",collection)) throw new WriteError(400,"Unknown collection");
        values["custom:"+collection] = value;
      }
      if (!Object.keys(values).length) throw new WriteError(400,"Missing bookmark action");
      db.transaction(()=>{
        for (const key of ids) {
          if (!live.get(owner,"bookmark",key)) throw new WriteError(404,"Unknown bookmark");
          change(owner,"bookmark",key,values);
        }
      }).immediate();
      return json({count:ids.length});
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
          if (b.plugin==="youtube") url.searchParams.set("t",String(t)); else url.hash = "t="+t;
          citation += " ["+Math.floor(t/60)+":"+String(t%60).padStart(2,"0")+"]("+url.href.replace(/[()]/g,encodeURIChar)+")";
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
