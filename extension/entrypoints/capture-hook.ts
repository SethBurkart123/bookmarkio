/**
 * Runs in the page's own world at document_start, once per page, whatever number of plugins capture there.
 * Wraps fetch and XMLHttpRequest, reads only responses a plugin's rules ask for, and hands each, as a JSON string, to that
 * plugin's extractor in its own user-script world. Nothing here can reach the extension or the network, and the page's own
 * requests come back untouched: the hook never awaits before returning and every path is wrapped in try/catch.
 */
export default defineUnlistedScript(() => {
  const MAX_BODY = 8 * 1024 * 1024;
  type Rule = { plugin: string; id: string; path: RegExp; host?: RegExp; methods: Set<string>; requestBody: boolean };
  const rules: Rule[] = [];
  const plugins = new Set<string>();

  // Each plugin's runtime announces its rules; the hook answers "bookmarkio:hook" so a runtime that ran first announces again.
  document.addEventListener("bookmarkio:announce", (e) => {
    try {
      const { plugin, responses } = JSON.parse(String((e as CustomEvent).detail)) as {
        plugin: string;
        responses: { id: string; path: string; host?: string; method?: string[]; requestBody?: boolean }[];
      };
      if (plugins.has(plugin)) return;
      plugins.add(plugin);
      for (const r of responses)
        rules.push({
          plugin, id: r.id, path: new RegExp(r.path), host: r.host ? new RegExp(r.host) : undefined,
          methods: new Set((r.method ?? ["GET", "POST"]).map((m) => m.toUpperCase())), requestBody: !!r.requestBody,
        });
    } catch { /* a malformed announcement is ignored */ }
  });
  document.dispatchEvent(new CustomEvent("bookmarkio:hook"));

  /** The first rule of each plugin this request matches. */
  function matching(method: string, url: URL): Rule[] {
    if (!rules.length) return [];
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

  function deliver(matched: Rule[], method: string, url: string, status: number, body: string, requestBody?: string) {
    for (const r of matched) {
      const detail = JSON.stringify({ plugin: r.plugin, rule: r.id, method, url, status, body, requestBody: r.requestBody ? requestBody : undefined });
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
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        void reader.cancel();
        return;
      }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.byteLength;
    }
    return new TextDecoder().decode(all);
  }

  const toUrl = (raw: unknown) => new URL(String(raw), location.href);

  // fetch: a Proxy keeps it looking native (name, length, toString).
  const nativeFetch = window.fetch;
  window.fetch = new Proxy(nativeFetch, {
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
          request = typeof body === "string" ? Promise.resolve(body) : req && !init?.body ? req.clone().text().catch(() => undefined) : Promise.resolve(undefined);
        }
      } catch {
        matched = [];
      }
      const result = Reflect.apply(target, thisArg, args) as Promise<Response>;
      if (matched.length)
        result.then(async (res) => {
          try {
            const body = await readCapped(res.clone());
            if (body !== undefined) deliver(matched, method, url, res.status, body, await request);
          } catch { /* the page keeps its response either way */ }
        }, () => {});
      return result;
    },
  });

  // XMLHttpRequest: remember open()'s method and URL, then read the response on loadend by its responseType.
  const proto = XMLHttpRequest.prototype;
  const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  proto.open = new Proxy(proto.open, {
    apply(target, xhr: XMLHttpRequest, args: unknown[]) {
      try {
        opened.set(xhr, { method: String(args[0]).toUpperCase(), url: toUrl(args[1]).href });
      } catch { /* unparsable URL: not ours */ }
      return Reflect.apply(target, xhr, args);
    },
  });
  proto.send = new Proxy(proto.send, {
    apply(target, xhr: XMLHttpRequest, args: unknown[]) {
      try {
        const meta = opened.get(xhr);
        const matched = meta ? matching(meta.method, new URL(meta.url)) : [];
        if (meta && matched.length) {
          const requestBody = typeof args[0] === "string" ? args[0] : undefined;
          xhr.addEventListener("loadend", () => {
            try {
              if (xhr.readyState !== XMLHttpRequest.DONE) return; // reopened by the page before this ran
              let body: string | undefined;
              if (xhr.responseType === "" || xhr.responseType === "text") body = xhr.responseText;
              else if (xhr.responseType === "json") body = xhr.response == null ? undefined : JSON.stringify(xhr.response);
              else if (xhr.responseType === "arraybuffer" && xhr.response) body = new TextDecoder().decode(xhr.response as ArrayBuffer);
              if (body !== undefined && body.length <= MAX_BODY) deliver(matched, meta.method, xhr.responseURL || meta.url, xhr.status, body, requestBody);
            } catch { /* blob and document responses are skipped */ }
          }, { once: true }); // a reused XHR must not carry this request's body into the next one
        }
      } catch { /* never in the page's way */ }
      return Reflect.apply(target, xhr, args);
    },
  });
});
