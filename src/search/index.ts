import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Bookmark, Moment, Reranker, SearchContext, SearchEngine, SearchHit, SearchIndex, SearchSelection, SearchState } from "../contracts";
import { paths } from "../paths";
import { loadSearchPlugins, settingsOf } from "../plugins";
import { emit, store } from "../store";
import { createKeyword } from "./keyword";
import { reranker } from "./rerank";
import { createModels } from "./models";
import { SEMANTIC_BATCH } from "./semantic";

const BATCH = 64; // bookmarks per index call; an engine with a model splits it further by its own measure
const RANK_K = 60;
const RERANK_TOP = 50;
const PROGRESS_MS = 1_000;
type Config = { engines: string[]; weights?: Record<string, number>; reranker?: string };
type Job = { bookmark: Bookmark; done: PromiseWithResolvers<void> };
/** One engine's indexing: single upserts first, the library feed behind them. total: the backlog's size when it was fed. */
type Runner = { urgent: Map<string, Job>; backlog: Map<string, Bookmark>; total: number; abort: AbortController; running?: Promise<void>; pace: [time: number, done: number][]; eta?: number };

/** Notes `done` in the run's samples, keeps the last 30s of them, and returns the seconds left at that pace; none until they span 5s. */
export function track(pace: Runner["pace"], done: number, total: number, now = Date.now()) {
  pace.push([now, done]);
  while (pace.length > 1 && pace[1]![0] < now - 30_000) pace.shift();
  const [t0, d0] = pace[0]!;
  if (now - t0 >= 5_000 && done > d0) return Math.round(((total - done) * (now - t0)) / 1000 / (done - d0));
}

function validMoment(m: Moment) {
  return m && Number.isFinite(m.start) && m.start >= 0 && Number.isFinite(m.end) && m.end > m.start;
}

// Join overlapping bands and short caption pauses. Each region inherits its best constituent's rank.
function mergeMoments(moments?: Moment[]) {
  if (!moments || moments.length < 2) return moments;
  const regions: (Moment & { rank: number })[] = [];
  for (const cue of moments.map((m, rank) => ({ ...m, rank })).sort((a, b) => a.start - b.start)) {
    const last = regions.at(-1);
    if (last && cue.start <= last.end + 0.5) {
      last.end = Math.max(last.end, cue.end);
      last.rank = Math.min(last.rank, cue.rank);
    } else regions.push(cue);
  }
  return regions.sort((a, b) => a.rank - b.rank).map(({ start, end }) => ({ start, end }));
}

async function ranked(answer: Promise<SearchHit[]>) {
  const hits = await answer;
  if (!Array.isArray(hits) || !hits.every(h => typeof h?.id === "string")) throw new Error("Expected ranked bookmark ids");
  return hits;
}

export function validateSelection(change: SearchSelection, engines: { id: string }[], rerankers: { id: string }[]) {
  for (const [id, weight] of Object.entries(change.weights ?? {})) {
    if (!Number.isFinite(weight) || weight < 0 || weight > 10) throw new Error(`Invalid weight for ${id}: expected 0 to 10`);
  }
  for (const id of [...(change.engines ?? []), ...Object.keys(change.weights ?? {})]) if (!engines.some(e => e.id === id)) throw new Error(`Unknown search engine: ${id}`);
  if (change.reranker != null && !rerankers.some(r => r.id === change.reranker)) throw new Error(`Unknown reranker: ${change.reranker}`);
}

/** library: every bookmark id, so an engine can drop its entries for bookmarks that are gone. */
export function createSearchIndex(library?: string[]): SearchIndex {
  // Built in. Plugin files add theirs behind these, and the first with an id wins.
  const semantic = createModels(library, { reindex: () => void index.reindex("semantic"), report: (force) => report(force) });
  const builtInEngines: SearchEngine[] = [createKeyword(), semantic.engine];
  const builtInRerankers: Reranker[] = [reranker];

  let engines = builtInEngines;
  let rerankers = builtInRerankers;
  async function refresh() {
    const found = await loadSearchPlugins();
    engines = [...builtInEngines, ...found.engines];
    rerankers = [...builtInRerankers, ...found.rerankers];
  }
  // shortcut: restart to reload a running engine after edits. A deleted engine stays configured and is skipped until restored.
  let ready = refresh();

  const prior = store.setting<Config>("search", { engines: [] });
  if (prior.engines.some(id => id === "text" || id === "images")) {
    store.setSetting("search", { ...prior, engines: [...new Set(prior.engines.map(id => id === "text" || id === "images" ? "keyword" : id))] });
  }
  const config = () => store.setting<Config>("search", { engines: ["keyword"] });
  const weightOf = (weights: Config["weights"], id: string) => weights && Object.hasOwn(weights, id) ? weights[id]! : 1;
  const enabled = () => config().engines.flatMap((id) => engines.find((e) => e.id === id) ?? []);

  const runners = new Map<string, Runner>();
  function runner(id: string): Runner {
    let r = runners.get(id);
    if (!r) runners.set(id, (r = { urgent: new Map(), backlog: new Map(), total: 0, abort: new AbortController(), pace: [] }));
    return r;
  }

  const errors = new Map<string, string>(); // by plugin id: its last failure, until a call of its succeeds
  /** One call on a plugin, in its context. A throw is logged once per failure streak and kept as its error. */
  async function attempt<T>(plugin: SearchEngine | Reranker, call: (ctx: SearchContext) => Promise<T>, signal = AbortSignal.timeout(5_000)): Promise<T | undefined> {
    const stopped = Promise.withResolvers<never>();
    const abort = () => stopped.reject(signal.reason);
    try {
      signal.throwIfAborted();
      signal.addEventListener("abort", abort);
      const dir = join(paths.search, plugin.id);
      mkdirSync(dir, { recursive: true });
      const log = (message: string) => console.log(`search ${plugin.id}: ${message}`);
      const value = await Promise.race([stopped.promise, call({ dir, settings: settingsOf(plugin), log, signal, mediaFile: (a) => (a.path ? join(paths.media, a.path) : undefined) })]);
      errors.delete(plugin.id);
      return value;
    } catch (e) {
      if (signal.aborted && signal.reason?.name === "AbortError") return; // cancelled, not a failure
      if (!errors.has(plugin.id)) console.error(`search: ${plugin.name} failed: ${e}`);
      errors.set(plugin.id, String(e));
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  const describe = (p: SearchEngine | Reranker) => ({ id: p.id, name: p.name, settings: p.settings, values: settingsOf(p) });
  function snapshot(): SearchState {
    const on = enabled();
    const weights = config().weights;
    const progress = (r?: Runner) => (r?.backlog.size ? { done: r.total - r.backlog.size, total: r.total, eta: r.eta } : undefined);
    return {
      engines: [...on, ...engines.filter((e) => !on.includes(e))].map((e) => ({ ...describe(e), enabled: on.includes(e), weight: weightOf(weights, e.id), progress: progress(runners.get(e.id)), error: errors.get(e.id) })),
      rerankers: rerankers.map(describe),
      reranker: rerankers.find((r) => r.id === config().reranker)?.id,
      semantic: semantic.state(),
    };
  }

  let reported = 0;
  function report(force = false) {
    if (!force && Date.now() - reported < PROGRESS_MS) return;
    reported = Date.now();
    emit({ type: "search", search: snapshot() });
  }

  const removed = new Set<string>();
  async function run(engine: SearchEngine, r: Runner) {
    while (r.urgent.size || r.backlog.size) {
      const size = engine.id === "semantic" ? SEMANTIC_BATCH : BATCH;
      const jobs = [...r.urgent.values().take(size)];
      const batch = jobs.length ? jobs.map(job => job.bookmark) : [...r.backlog.values().take(size)];
      if (engine.id === "semantic") {
        const large = batch.findIndex(b => b.article || b.pdf?.text || b.attachments.some(a => a.path && a.type !== "other"));
        if (large >= 0) batch.length = Math.max(1, large); // document passages and saved videos get their own indexing budget
        jobs.splice(batch.length);
      }
      for (const job of jobs) r.urgent.delete(job.bookmark.id);
      await attempt(engine, async ctx => {
        try {
          await engine.index(batch, ctx);
        } finally {
          const stale = batch.filter(b => removed.has(b.id)).map(b => b.id);
          if (stale.length) await attempt(engine, clean => engine.remove(stale, clean));
        }
      }, AbortSignal.any([r.abort.signal, AbortSignal.timeout(60_000)]));
      for (const job of jobs) job.done.resolve();
      // Only the copy that was fed leaves the backlog: a reindex meanwhile put a fresh one in, which stays.
      for (const b of batch) if (r.backlog.get(b.id) === b) r.backlog.delete(b.id);
      await new Promise<void>((resolve) => setImmediate(resolve)); // lets requests in between batches
      if (r.total) {
        r.eta = track(r.pace, r.total - r.backlog.size, r.total);
        report(!r.backlog.size); // at once when the library feed ended: done, cancelled, or its last bookmarks were removed
      }
      if (!r.backlog.size) {
        if (r.total && engine === semantic.engine) semantic.settle();
        r.total = 0;
      }
    }
    r.running = undefined;
  }
  // Starts on a microtask, behind the other upserts of this tick, so a burst is one batch.
  const start = (engine: SearchEngine, r: Runner) => void (r.running ??= Promise.resolve().then(() => run(engine, r)));

  const index: SearchIndex = {
    // Never waits for plugin files: an engine still loading at start gets the bookmark from the reindex that follows.
    async upsert(b) {
      removed.delete(b.id);
      await Promise.all(enabled().map((engine) => {
        const r = runner(engine.id);
        r.backlog.delete(b.id);
        const done = r.urgent.get(b.id)?.done ?? Promise.withResolvers<void>();
        r.urgent.set(b.id, { bookmark: b, done });
        start(engine, r);
        return done.promise;
      }));
    },

    async remove(id) {
      removed.add(id);
      await ready;
      for (const r of runners.values()) {
        r.urgent.get(id)?.done.resolve();
        r.urgent.delete(id);
        r.backlog.delete(id);
      }
      await Promise.all(engines.map((engine) => attempt(engine, (ctx) => engine.remove([id], ctx))));
    },

    async semanticMatches(query, limit) {
      if (!config().engines.includes("semantic")) return [];
      return await attempt(semantic.engine, ctx => semantic.engine.query(query, limit, ctx)) ?? [];
    },
    async search(query, limit = 50) {
      await ready;
      const deadline = AbortSignal.timeout(5_000);
      const weights = config().weights;
      const answers = await Promise.all(enabled().filter(e => weightOf(weights, e.id) !== 0).map(async engine => ({
        weight: weightOf(weights, engine.id),
        hits: await attempt(engine, ctx => ranked(engine.query(query, limit, ctx)), deadline),
      })));
      // Reciprocal rank: a score only falls with rank, so one engine keeps its order, and the stable sort gives a tie to the earlier engine.
      const scores = new Map<string, number>();
      const sections = new Map<string, Moment[]>();
      for (const { weight, hits } of answers) {
        const seen = new Set<string>();
        for (const { id, moments } of hits ?? []) {
          if (seen.has(id) || removed.has(id)) continue;
          seen.add(id);
          scores.set(id, (scores.get(id) ?? 0) + weight / (RANK_K + seen.size));
          if (Array.isArray(moments) && moments.length && moments.every(validMoment)) {
            sections.set(id, [...(sections.get(id) ?? []), ...moments]);
          }
        }
      }
      let ids = [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);

      const reranker = rerankers.find((r) => r.id === config().reranker);
      if (reranker) {
        const top = ids.slice(0, RERANK_TOP).flatMap((id) => store.bookmark(id) ?? []);
        const best = await attempt(reranker, (ctx) => ranked(reranker.rerank(query, top, ctx)), deadline);
        if (best) ids = [...new Set([...best.map(h => h.id).filter(id => top.some(b => b.id === id)), ...ids])]; // its order, then the rest in theirs
      }
      return ids.filter(id => !removed.has(id)).slice(0, limit).map(id => ({ id, moments: mergeMoments(sections.get(id)) }));
    },

    async state() {
      await (ready = refresh()); // a plugin written or installed since shows up
      return snapshot();
    },

    async set(change) {
      await (ready = refresh());
      validateSelection(change, engines, rerankers);
      const before = config();
      const on = [...new Set(change.engines ?? before.engines)];
      store.setSetting("search", { engines: on, weights: { ...before.weights, ...change.weights }, reranker: change.reranker === undefined ? before.reranker : (change.reranker ?? undefined) });
      for (const id of before.engines) if (!on.includes(id)) index.cancel(id); // its index stays on disk
      for (const id of on) if (!before.engines.includes(id)) await index.reindex(id);
      report(true);
      return snapshot();
    },

    async reindex(id) {
      await ready;
      const bookmarks = store.bookmarks();
      for (const engine of enabled()) {
        if (id && engine.id !== id) continue;
        const r = runner(engine.id);
        const pending = engine === semantic.engine ? (await attempt(engine, async () => semantic.pending(bookmarks))) ?? bookmarks : bookmarks;
        for (const b of pending) if (!r.urgent.has(b.id)) r.backlog.set(b.id, b);
        r.total = r.backlog.size;
        r.eta = track((r.pace = []), 0, r.total);
        start(engine, r);
      }
    },

    useModel(id) {
      if (!enabled().includes(semantic.engine)) throw new Error("Turn on Semantic first");
      semantic.use(id);
    },

    removeModel: semantic.remove,

    cancel(id) {
      const r = runner(id);
      r.abort.abort();
      r.abort = new AbortController();
      r.backlog.clear();
    },
  };
  return index;
}
