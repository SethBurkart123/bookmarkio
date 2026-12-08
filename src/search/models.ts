import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { AutoConfig, env, ModelRegistry } from "./transformers";
import type { SearchEngine, SemanticState } from "../contracts";
import { paths } from "../paths";
import { store } from "../store";
import { DEFAULT_SPEC, type Spec } from "./embedding-model";
import { createSemantic, fileOf } from "./semantic";

/** Tested here. Any other Hugging Face repo with ONNX weights of a text encoder can be added by its id. */
export const PRESETS: (Spec & { name: string })[] = [
  { name: "EmbeddingGemma 2", ...DEFAULT_SPEC },
  { name: "EmbeddingGemma 300M", id: "onnx-community/embeddinggemma-300m-ONNX", dtype: "q8", pooling: "mean", media: false },
  { name: "MiniLM L6", id: "Xenova/all-MiniLM-L6-v2", dtype: "q8", pooling: "mean", media: false },
];

/** active: the model search uses. next: the one being prepared, resumed after a restart. */
type Saved = { active: string; models: Spec[]; next?: Spec };
const saved = () => store.setting<Saved>("semantic", { active: DEFAULT_SPEC.id, models: [DEFAULT_SPEC] });
const save = (change: Partial<Saved>) => store.setSetting("semantic", { ...saved(), ...change });
const dir = () => join(paths.search, "semantic");
const nameOf = (id: string) => PRESETS.find(p => p.id === id)?.name ?? id;

/** The model's download folder; ids are checked here, as they name folders that get deleted. */
function cacheOf(id: string) {
  const root = resolve(env.cacheDir!);
  const folder = resolve(root, id);
  if (!/^[\w-]+\/[\w.-]+$/.test(id) || id.includes("..") || !folder.startsWith(root + sep)) throw new Error("Expected a Hugging Face model id, like owner/name");
  return folder;
}

function bytesOf(id: string) {
  const folder = cacheOf(id);
  const files = existsSync(folder) ? readdirSync(folder, { recursive: true }).map(f => join(folder, String(f))) : [];
  return [...files, fileOf(dir(), id)].reduce((n, f) => {
    const stat = statSync(f, { throwIfNoEntry: false });
    return n + (stat?.isFile() ? stat.size : 0);
  }, 0);
}

async function specOf(id: string): Promise<Spec> {
  const s = saved();
  const known = [...s.models, ...(s.next ? [s.next] : []), ...PRESETS].find(m => m.id === id);
  if (known) return known;
  const config = await AutoConfig.from_pretrained(id);
  const dtypes = await ModelRegistry.get_available_dtypes(id, { config });
  const dtype = (["q8", "q4", "fp16", "fp32"] as const).find(d => dtypes.includes(d));
  if (!dtype) throw new Error(`${id} has no ONNX weights`);
  // Sentence-transformers repos name their pooling; most encoders without one were trained with mean pooling.
  const pool: Record<string, boolean> = await fetch(`${env.remoteHost}${id}/resolve/main/1_Pooling/config.json`).then(r => (r.ok ? r.json() : {}), () => ({}));
  if (pool.pooling_mode_max_tokens || pool.pooling_mode_lasttoken || pool.pooling_mode_weightedmean_tokens) throw new Error(`${id} uses a pooling search does not support`);
  return { id, dtype, pooling: pool.pooling_mode_cls_token ? "cls" : "mean", media: config.model_type === "embedding_gemma2" };
}

type Next = { id: string; spec?: Spec; engine?: ReturnType<typeof createSemantic>; download?: { loaded: number; total: number }; ready?: true; error?: string };

/**
 * The semantic engine over a choice of models. Search keeps using the active model while the next one downloads and
 * builds its own index, fed by the same library runs; once a run ends with every bookmark in it, search switches over.
 */
export function createModels(library: string[] | undefined, hooks: { reindex(): void; report(force?: boolean): void }) {
  const start = saved();
  let active = createSemantic(start.models.find(m => m.id === start.active) ?? DEFAULT_SPEC, library);
  let next: Next | undefined;

  async function prepare(mine: Next) {
    try {
      const spec = (mine.spec = await specOf(mine.id));
      if (next !== mine) return;
      save({ next: spec });
      mine.engine = createSemantic({ ...spec, cpu: true }, store.bookmarkIds(), (p) => {
        mine.download = p;
        hooks.report();
      });
      await mine.engine.probe(); // downloads the model and checks that it embeds
      if (next !== mine) return;
      if (!saved().models.some(m => m.id === spec.id)) {
        mine.engine.close();
        save({ models: [...saved().models, spec], next: undefined });
        next = undefined;
        return;
      }
      mine.download = undefined;
      mine.ready = true;
      hooks.reindex();
    } catch (e) {
      if (next === mine) mine.error = String(e);
    } finally {
      if (next !== mine && !saved().models.some(m => m.id === mine.id) && next?.id !== mine.id) discard(mine);
      hooks.report(true);
    }
  }

  /** Stops a model and deletes its files unless it was added before. */
  function discard({ id, engine }: Next) {
    engine?.close();
    if (saved().models.some(m => m.id === id)) return;
    rmSync(cacheOf(id), { recursive: true, force: true });
    rmSync(fileOf(dir(), id), { force: true });
  }

  if (start.next) void prepare((next = { id: start.next.id }));

  const engine: SearchEngine = {
    id: "semantic",
    name: "Semantic",
    async index(bookmarks, ctx) {
      await active.index(bookmarks, ctx);
      const mine = next;
      if (!mine?.ready || mine.error) return;
      await mine.engine!.index(bookmarks, ctx).catch((e) => {
        if (ctx.signal.aborted) throw e;
        mine.error = String(e); // the active model keeps serving; Retry resumes from what is indexed
        hooks.report(true);
      });
    },
    async remove(ids, ctx) {
      await active.remove(ids, ctx);
      await next?.engine?.remove(ids, ctx);
    },
    async query(text, limit, ctx) {
      const engine = active;
      try {
        return await engine.query(text, limit, ctx);
      } catch (error) {
        if (engine === active || ctx.signal.aborted) throw error;
        return active.query(text, limit, ctx);
      }
    },
  };

  return {
    engine,
    pending(bookmarks: Parameters<typeof active.pending>[0]) {
      // Preparing another model still needs the library feed for its own index.
      return next?.ready && !next.error ? bookmarks : active.pending(bookmarks, dir());
    },
    /** Adds the model or switches back to an added one, in the background; again on a failed one retries it. */
    use(id: string) {
      cacheOf(id);
      if (id === saved().active) return;
      if (next && next.id !== id) throw new Error(`${nameOf(next.id)} is still being prepared`);
      if (next && !next.error) return;
      if (next) next.engine?.close();
      void prepare((next = { id }));
      hooks.report(true);
    },
    /** Cancels the model being prepared, else deletes an added model's download and index. */
    remove(id: string) {
      if (id === saved().active) throw new Error("The active model cannot be removed");
      if (next?.id === id) {
        const cancelled = next;
        next = undefined;
        save({ next: undefined });
        discard(cancelled);
      } else if (saved().models.some(m => m.id === id)) {
        save({ models: saved().models.filter(m => m.id !== id) });
        discard({ id });
      }
      hooks.report(true);
    },
    /** Called when a library run ends: switches to the next model if its index holds every bookmark. */
    settle() {
      const mine = next;
      if (!mine?.ready || mine.error) return;
      const missing = store.bookmarkIds().filter(id => !mine.engine!.has(id)).length;
      if (missing) mine.error = `Indexing stopped with ${missing} bookmarks left`;
      else {
        // A fresh engine on the same index takes the GPU the old one gives up.
        mine.engine!.close();
        active.close();
        active = createSemantic(mine.spec!);
        next = undefined;
        save({ active: mine.id, models: [...saved().models.filter(m => m.id !== mine.id), mine.spec!], next: undefined });
      }
      hooks.report(true);
    },
    state(): SemanticState {
      const s = saved();
      const ids = new Set([...s.models.map(m => m.id), ...PRESETS.map(p => p.id), ...(next ? [next.id] : [])]);
      return {
        models: [...ids].map(id => {
          const installed = s.models.some(m => m.id === id);
          const spec = s.models.find(m => m.id === id) ?? PRESETS.find(p => p.id === id) ?? next?.spec;
          return { id, name: nameOf(id), media: !!spec?.media, installed, active: id === s.active, bytes: installed || next?.id === id ? bytesOf(id) : undefined };
        }),
        next: next && { id: next.id, download: next.download, error: next.error },
      };
    },
  };
}
