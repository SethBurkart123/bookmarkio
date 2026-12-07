import { CircleStopIcon, ImageIcon, ListOrderedIcon, RotateCwIcon, SearchIcon, SlidersHorizontalIcon, SparklesIcon, TextSearchIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Api, SearchState } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Fields, IconButton, Pane, Section, SettingRow, SwitchRow } from "./controls.tsx";
import { Button } from "@/components/fluid/button";
import { Switch } from "@/components/fluid/switch";
import { Tooltip } from "@/components/fluid/tooltip";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Empty, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@/components/ui/number-field";
import { Spinner } from "@/components/ui/spinner";

/** An engine or a re-ranker; at most one re-ranker is on. */
export type Engine = SearchState["engines"][number] & { reranker?: true };
type Search = ReturnType<typeof useSearch>;

const ICONS: Record<string, LucideIcon> = { keyword: TextSearchIcon, text: TextSearchIcon, semantic: SparklesIcon, images: ImageIcon };
export const EngineIcon = ({ engine }: { engine: { id: string; reranker?: true } }) => {
  const Icon = ICONS[engine.id] ?? (engine.reranker ? ListOrderedIcon : SearchIcon);
  return <Icon />;
};

const number = new Intl.NumberFormat();
/** Two units: "12s", "2m 10s", "1h 05m". */
const duration = (s: number) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`);

/** Seconds left at the pace of the last 30s of progress events; none until there are 5s of them. */
function useSecondsLeft(p?: { done: number; total: number }) {
  const samples = useRef<[time: number, done: number][]>([]);
  const s = samples.current;
  if (!p || p.done < (s.at(-1)?.[1] ?? 0)) s.length = 0; // finished, or a rebuild started over
  if (p && s.at(-1)?.[1] !== p.done) s.push([Date.now(), p.done]);
  while (s.length > 1 && s[1]![0] < Date.now() - 30_000) s.shift();
  const [t0, d0] = s[0] ?? [0, 0];
  const [t1, d1] = s.at(-1) ?? [0, 0];
  if (p && t1 - t0 >= 5_000) return Math.round(((p.total - p.done) * (t1 - t0)) / 1000 / (d1 - d0));
}

/** The search engines and re-rankers as one list, kept live by the server's events; window focus reloads it, as it does the platforms. */
export function useSearch() {
  const [state, setState] = useState<SearchState>();
  const reload = () => api("GET /api/search").then(setState);
  useEffect(() => {
    reload();
    const onState = (e: Event) => setState((e as CustomEvent<SearchState>).detail);
    addEventListener("bookmarkest:engines", onState);
    addEventListener("focus", reload);
    return () => {
      removeEventListener("bookmarkest:engines", onState);
      removeEventListener("focus", reload);
    };
  }, []);

  const engines: Engine[] = state ? [...state.engines, ...state.rerankers.map((r) => ({ ...r, weight: 1, enabled: r.id === state.reranker, reranker: true as const }))] : [];
  const set = (body: Api["PUT /api/search"]["in"]) => api("PUT /api/search", { body }).then(setState);
  const toggle = (e: Engine) =>
    set(e.reranker ? { reranker: e.enabled ? null : e.id } : { engines: state!.engines.filter((x) => (x.id === e.id ? !e.enabled : x.enabled)).map((x) => x.id) });
  const weigh = (e: Engine, weight: number) => set({ weights: { [e.id]: weight } });
  return { engines, toggle, weigh, reload };
}

/** What an engine's nav row shows after its name: that it is indexing, else that it failed. */
export function engineCue(e: Engine) {
  if (e.progress) return <Spinner className="size-4 shrink-0 text-muted-foreground" />;
  if (e.enabled && e.error) return <TriangleAlertIcon role="img" aria-label="Needs attention" className="size-4 shrink-0 text-warning" />;
}

/** One engine: its index progress, its last error and the settings it declares. */
export function EnginePane({ engine: e, search }: { engine: Engine; search: Search }) {
  const failed = e.enabled && !e.progress && e.error;
  const left = useSecondsLeft(e.progress);
  return (
    <Pane
      icon={<EngineIcon engine={e} />}
      title={e.name}
      meta={
        e.progress && (
          <span className="flex items-center gap-2 text-muted-foreground text-sm tabular-nums">
            <span className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-brand/70" style={{ width: `${(e.progress.done / e.progress.total) * 100}%` }} />
            </span>
            <span className="whitespace-nowrap">
              {number.format(e.progress.done)} of {number.format(e.progress.total)}
              {left !== undefined && ` (${duration(left)} left)`}
            </span>
            <Tooltip content="Stop indexing">
              <Button variant="ghost" size="icon-xs" className="shrink-0" aria-label="Stop indexing" onClick={() => api("POST /api/search/cancel", { body: { engine: e.id } }).then(search.reload)}>
                <CircleStopIcon className="size-4" />
              </Button>
            </Tooltip>
          </span>
        )
      }
      actions={
        !e.progress &&
        e.enabled &&
        !e.reranker && (
          <IconButton label="Rebuild index" onClick={() => api("POST /api/search/reindex", { body: { engine: e.id } }).then(search.reload)}>
            <RotateCwIcon />
          </IconButton>
        )
      }
    >
      {failed && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle className="[overflow-wrap:anywhere]">{e.error}</AlertTitle>
        </Alert>
      )}
      {e.settings?.length ? (
        <Section title="Settings">
          <Fields fields={e.settings} values={e.values} onChange={(body) => api("PUT /api/plugins/:id/settings", { id: e.id, body }).then(search.reload)} />
        </Section>
      ) : (
        <Empty>
          <EmptyMedia variant="icon">
            <SlidersHorizontalIcon />
          </EmptyMedia>
          <EmptyTitle>No settings</EmptyTitle>
        </Empty>
      )}
    </Pane>
  );
}

/** The search overview: every engine with its switch and weight, then the re-rankers. The only place weights live. */
export function SearchPane({ search }: { search: Search }) {
  const toggle = (e: Engine) => ({ label: e.name, checked: e.enabled, onToggle: () => search.toggle(e) });
  return (
    <Pane icon={<SearchIcon />} title="Search">
      <Section title="Engines">
        {search.engines
          .filter((e) => !e.reranker)
          .map((e) => (
            <SettingRow key={e.id} label={e.name} icon={<EngineIcon engine={e} />}>
              {/* Keyed by the saved weight, so a save elsewhere shows here. */}
              <NumberField key={e.weight} disabled={!e.enabled} className="w-auto" size="sm" min={0} max={10} step={0.5} defaultValue={e.weight} onValueCommitted={(w) => w != null && w !== e.weight && search.weigh(e, w)}>
                <NumberFieldGroup className="w-16">
                  <NumberFieldInput aria-label={`${e.name} weight`} className="text-end tabular-nums" onKeyDown={(k) => k.key === "Enter" && k.currentTarget.blur()} />
                </NumberFieldGroup>
              </NumberField>
              <Switch className="p-0 [&>span:last-child]:sr-only" size="compact" {...toggle(e)} />
            </SettingRow>
          ))}
      </Section>
      <Section title="Reranker">
        {search.engines
          .filter((e) => e.reranker)
          .map((e) => (
            <SwitchRow key={e.id} icon={<EngineIcon engine={e} />} {...toggle(e)} />
          ))}
      </Section>
    </Pane>
  );
}
