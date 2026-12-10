import type { Access, EnrichContext, Media, SearchIndex } from "./contracts";
import { merge, normalizeItem, readHandoff } from "./links";
import { readPdf, savedPdf } from "./media/pdf";
import { capturePreview, quickLook } from "./media/preview";
import { loadPlugins } from "./plugins";
import { createPublicContext } from "./sdk";
import { store, subscribe } from "./store";

const PAUSE_MS = 2_000;
const LIMITED_MS = 15 * 60_000;

let prioritize: ((id: string) => void) | undefined;

export function enrichFirst(id: string) {
  prioritize?.(id);
}

/** One public read at a time. Each cooling host releases its waiting posts together. */
export function startEnrich(index: SearchIndex, access: Access, pauseMs = PAUSE_MS, media?: Media) {
  const todo = new Set<string>();
  let first: string | undefined;
  const waiting = new Map<string, Set<string>>();
  let running: Promise<void> | undefined;

  function add(id: string) {
    todo.add(id);
    running ??= drain();
  }

  async function drain() {
    try {
      const plugins = new Map((await loadPlugins()).map((p) => [p.id, p]));
      while (todo.size) {
        const id = first && todo.has(first) ? first : todo.values().next().value!;
        todo.delete(id);
        const b = store.bookmark(id);
        const plugin = b && plugins.get(b.plugin);
        const pdf = b && !b.needsPageRead && !b.pdf && savedPdf(b);
        if (!b || !plugin || !(pdf || b.needsPageRead || plugin.enrich)) continue;
        const host = URL.parse(b.url)?.hostname ?? b.plugin;
        const pending = !pdf && waiting.get(host);
        if (pending) {
          pending.add(id);
          continue;
        }

        if (id === first) first = undefined;
        let delay = pauseMs;
        const retry = new Set<string>();
        try {
          if (b.needsPageRead) {
            const item = await readHandoff(b, plugin);
            const now = store.bookmark(id);
            if (!now?.needsPageRead) continue;
            const next = item ? merge(now, { ...item, partial: now.partial }, plugin) : { ...now, needsPageRead: undefined };
            store.saveBookmark(next);
            if (next.attachments.some((a) => !a.path)) void media?.save(next);
            await index.upsert(next);
          } else {
            const targetUrl = URL.parse(b.url) ?? new URL("https://localhost");
            const pub = createPublicContext(targetUrl, async () => ({ url: b.url, title: b.title ?? targetUrl.hostname, siteName: targetUrl.hostname }));
            const ctx: EnrichContext = {
              fetch: pub.fetch,
              json: pub.json,
              text: pub.text,
              screenshot: () => capturePreview(access, b),
              quickLook: () => quickLook(b),
            };
            const patch = pdf ? { pdf: await readPdf(pdf) } : await plugin.enrich!(b, ctx);
            if (!patch) continue;
            const now = store.bookmark(id);
            if (now && (!pdf || savedPdf(now) === pdf)) {
              const next = {
                ...now,
                ...patch,
                ...(patch.creator && !patch.author ? { author: patch.creator.name } : {}),
                meta: { ...now.meta, ...patch.meta },
              };
              store.saveBookmark(next);
              await index.upsert(next);
            }
          }
        } catch (e) {
          console.warn(`enrich ${id}: ${e}`);
          const cause = (e instanceof Error ? e.cause ?? e : e) as NodeJS.ErrnoException | undefined;
          if (/\b429\b/.test(String(e)) || ["ENETDOWN", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN", "NetworkUnreachable"].includes(cause?.code ?? "")) {
            delay = LIMITED_MS;
            if (b.needsPageRead) retry.add(id);
          } else if (b.needsPageRead) {
            const now = store.bookmark(id);
            if (now?.needsPageRead) store.saveBookmark({ ...now, needsPageRead: undefined });
          }
        }
        if (pdf) continue;
        waiting.set(host, retry);
        setTimeout(() => {
          waiting.delete(host);
          for (const id of retry) add(id);
        }, delay).unref();
      }
    } finally {
      running = undefined;
    }
  }

  prioritize = (id) => { first = id; add(id); };
  const legacy = !store.setting("handoffReadsMarked", false);
  const backfill = !store.setting("webPreviewsMarked", false);
  if (backfill || legacy) for (const b of store.bookmarks()) {
    const needsPreview = backfill && b.plugin === "web" && !b.attachments.some((a) => a.type === "image");
    if (needsPreview || legacy && !b.collections.length && store.memberships(b.id).some((m) => m.plugin !== b.plugin || m.collection === "Imported"))
      store.saveBookmark({ ...b, needsPageRead: true });
  }
  for (const id of store.bookmarkIds()) add(id);
  if (backfill) store.setSetting("webPreviewsMarked", true);
  if (legacy) store.setSetting("handoffReadsMarked", true);
  subscribe((e) => e.type === "bookmark" && add(e.id));
}
