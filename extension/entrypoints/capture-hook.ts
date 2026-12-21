/**
 * Runs in the page's own world at document_start, once per page, whatever number of plugins capture there.
 * Wraps fetch and XMLHttpRequest, reads only responses a plugin's rules ask for, and hands each, as a JSON string, to that
 * plugin's extractor in its own user-script world. Nothing here can reach the extension or the network, and the page's own
 * requests come back untouched: the hook never awaits before returning and every path is wrapped in try/catch.
 */
import type { ResponseRule } from "../../src/capture/types";

export default defineUnlistedScript(() => {
  const MAX_BODY = 8 * 1024 * 1024;
  type Rule = { plugin: string; id: string; path: RegExp; host?: RegExp; methods: Set<string>; requestBody: ResponseRule["requestBody"] };
  const rules: Rule[] = [];
  const plugins = new Set<string>();

  // Each plugin's runtime announces its rules; the hook answers "bookmarkio:hook" so a runtime that ran first announces again.
  document.addEventListener("bookmarkio:announce", (e) => {
    try {
      const { plugin, responses } = JSON.parse(String((e as CustomEvent).detail)) as { plugin: string; responses: ResponseRule[] };
      if (plugins.has(plugin)) return;
      plugins.add(plugin);
      for (const r of responses)
        rules.push({
          plugin, id: r.id, path: new RegExp(r.path), host: r.host ? new RegExp(r.host) : undefined,
          methods: new Set((r.method ?? ["GET", "POST"]).map((m) => m.toUpperCase())), requestBody: r.requestBody,
        });
    } catch { /* a malformed announcement is ignored */ }
  });
  document.dispatchEvent(new CustomEvent("bookmarkio:hook"));

  /** The first rule of each plugin this request matches. */
  function matching(method: string, url: URL): Rule[] {
    const out: Rule[] = [];
    const taken = new Set<string>();
    for (const r of rules) {
      if (taken.has(r.plugin) || !r.methods.has(method)) continue;
      if (r.host ? !r.host.test(url.host) : url.host !== location.host) continue;
      if (!r.path.test(url.pathname)) continue;
      taken.add(r.plugin);
      out.push(r);
    }
    return out;
  }

  function fields(body: string | undefined, allow: ResponseRule["requestBody"]) {
    if (!body || !allow) return;
    if (allow === true) return body;
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { data = Object.fromEntries(new URLSearchParams(body)); }
    if (data && typeof data === "object") return JSON.stringify(Object.fromEntries(allow.map(key => [key, data[key]])));
  }

  function deliver(matched: Rule[], method: string, url: string, status: number, body: string, requestBody?: string) {
    for (const r of matched) {
      const detail = JSON.stringify({ plugin: r.plugin, rule: r.id, method, url, status, body, requestBody: fields(requestBody, r.requestBody) });
      document.dispatchEvent(new CustomEvent("bookmarkio:response", { detail }));
    }
  }

  async function readCapped(res: Response): Promise<string | undefined> {
    const type = res.headers.get("content-type") ?? "";
    if (/text\/event-stream|application\/octet-stream|^image\/|^video\/|^audio\//.test(type)) return;
    const length = Number(res.headers.get("content-length"));
    if (length > MAX_BODY) return;
    const reader = res.body?.getReader();
    if (!reader) return res.text();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks as BlobPart[]).text();
      size += value.byteLength;
      if (size > MAX_BODY) {
        void reader.cancel();
        return;
      }
      chunks.push(value);
    }
  }

  const toUrl = (raw: unknown) => new URL(String(raw), location.href);

  function requestText(body: unknown) {
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      const form = new URLSearchParams();
      for (const [key, value] of body) if (typeof value === "string") form.append(key, value);
      return form.toString();
    }
  }

  // fetch: a Proxy keeps it looking native (name, length, toString).
  window.fetch = new Proxy(window.fetch, {
    apply(target, thisArg, args: Parameters<typeof fetch>) {
      let matched: Rule[] = [];
      let request: Promise<string | undefined> | undefined;
      let method = "GET";
      let url = "";
      try {
        const [input, init] = args;
        const req = input instanceof Request ? input : undefined;
        method = (init?.method ?? req?.method ?? "GET").toUpperCase();
        const parsed = toUrl(req ? req.url : input);
        url = parsed.href;
        matched = matching(method, parsed);
        // Read before the page's own request uses the body up.
        if (matched.some((r) => r.requestBody)) {
          const body = init?.body;
          request = req && !body ? req.clone().text().catch(() => undefined) : Promise.resolve(requestText(body));
        }
      } catch {
        matched = [];
      }
      const result = Reflect.apply(target, thisArg, args) as Promise<Response>;
      if (matched.length)
        result.then(async (res) => {
          try {
            const body = await readCapped(res.clone());
            // Rules describe the response URL, so a redirect elsewhere is matched again.
            const final = res.url || url;
            const hit = final === url ? matched : matching(method, new URL(final));
            if (body !== undefined && hit.length) deliver(hit, method, final, res.status, body, await request);
          } catch { /* the page keeps its response either way */ }
        }, () => {});
      return result;
    },
  });

  // XMLHttpRequest: remember open()'s method and URL, then read the response on loadend by its responseType.
  const proto = XMLHttpRequest.prototype;
  const opened = new WeakMap<XMLHttpRequest, { method: string; url: URL }>();
  // A request's loadend listener, dropped if the page reopens the XHR first (open() ends a request without loadend).
  const pending = new WeakMap<XMLHttpRequest, () => void>();
  proto.open = new Proxy(proto.open, {
    apply(target, xhr: XMLHttpRequest, args: unknown[]) {
      let next: { method: string; url: URL } | undefined;
      try {
        next = { method: String(args[0]).toUpperCase(), url: toUrl(args[1]) };
      } catch { /* unparsable URL: not ours */ }
      // A rejected open() leaves the request it would have replaced running, so bookkeeping changes only after it returns.
      const result = Reflect.apply(target, xhr, args);
      const old = pending.get(xhr);
      if (old) xhr.removeEventListener("loadend", old);
      pending.delete(xhr);
      if (next) opened.set(xhr, next);
      else opened.delete(xhr);
      return result;
    },
  });
  proto.send = new Proxy(proto.send, {
    apply(target, xhr: XMLHttpRequest, args: unknown[]) {
      let onEnd: (() => void) | undefined;
      const prev = pending.get(xhr);
      try {
        const meta = opened.get(xhr);
        const matched = meta ? matching(meta.method, meta.url) : [];
        if (meta && matched.length) {
          const requestBody = matched.some(r => r.requestBody) ? requestText(args[0]) : undefined;
          onEnd = () => {
            pending.delete(xhr);
            try {
              let body: string | undefined;
              if (xhr.responseType === "" || xhr.responseType === "text") body = xhr.responseText;
              else if (xhr.responseType === "json") body = xhr.response == null ? undefined : JSON.stringify(xhr.response);
              else if (xhr.responseType === "arraybuffer" && xhr.response) body = new TextDecoder().decode(xhr.response as ArrayBuffer);
              const final = xhr.responseURL || meta.url.href;
              const hit = final === meta.url.href ? matched : matching(meta.method, new URL(final));
              if (body !== undefined && body.length <= MAX_BODY && hit.length) deliver(hit, meta.method, final, xhr.status, body, requestBody);
            } catch { /* blob and document responses are skipped */ }
          };
          // Added before send(), since a synchronous request ends inside it.
          pending.set(xhr, onEnd);
          xhr.addEventListener("loadend", onEnd, { once: true });
        }
      } catch { /* never in the page's way */ }
      try {
        return Reflect.apply(target, xhr, args);
      } catch (e) {
        // send() refused (already sent): the request in flight keeps its own listener.
        if (onEnd) {
          xhr.removeEventListener("loadend", onEnd);
          if (prev) pending.set(xhr, prev);
          else pending.delete(xhr);
        }
        throw e;
      }
    },
  });
});
