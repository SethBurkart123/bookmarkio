import { BoxIcon, CircleStopIcon, DownloadIcon, FilmIcon, ImageIcon, ListOrderedIcon, RotateCwIcon, SearchIcon, SlidersHorizontalIcon, SparklesIcon, TextSearchIcon, TriangleAlertIcon, TypeIcon, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Api, SearchState } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { Confirm, Fields, IconButton, Pane, Section, SettingRow, SwitchRow } from "./controls.tsx";
import { Badge } from "@/components/fluid/badge";
import { Button } from "@/components/fluid/button";
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/fluid/combobox";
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
  return { engines, semantic: state?.semantic, toggle, weigh, reload };
}

/** What an engine's nav row shows after its name: that it is indexing, else that it failed. */
export function engineCue(e: Engine) {
  if (e.progress) return <Spinner className="size-4 shrink-0 text-muted-foreground" />;
  if (e.enabled && e.error) return <TriangleAlertIcon role="img" aria-label="Needs attention" className="size-4 shrink-0 text-warning" />;
}

const Bar = ({ done, total }: { done: number; total: number }) => (
  <span className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted">
    <span className="block h-full rounded-full bg-brand/70" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
  </span>
);

const StopButton = ({ label, onClick }: { label: string; onClick(): void }) => (
  <Tooltip content={label}>
    <Button variant="ghost" size="icon-xs" className="shrink-0" aria-label={label} onClick={onClick}>
      <CircleStopIcon className="size-4" />
    </Button>
  </Tooltip>
);

/** What a model embeds, as icons. */
const Modalities = ({ media }: { media: boolean }) => (
  <Tooltip content={media ? "Text, images and video" : "Text"}>
    <span className="flex shrink-0 gap-1 text-muted-foreground *:size-3.5" aria-label={media ? "Text, images and video" : "Text"}>
      <TypeIcon />
      {media && <ImageIcon />}
      {media && <FilmIcon />}
    </span>
  </Tooltip>
);

/**
 * Semantic's models. Search keeps the active one until the next has downloaded and indexed every bookmark, then switches.
 * An added one can be switched back to or removed; any other Hugging Face ONNX encoder can be added by its id.
 */
function Models({ engine: e, search }: { engine: Engine; search: Search }) {
  const { models, next } = search.semantic!;
  const active = models.find(m => m.active);
  const [choice, choose] = useState("");
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = choice || active?.id || "";
  const model = models.find(m => m.id === selected);
  const options = models.map(m => ({ value: m.id, label: m.name }));
  if (custom && !models.some(m => m.id === custom)) options.push({ value: custom, label: custom });
  const progress = next?.download ? { done: next.download.loaded, total: next.download.total } : e.progress;
  async function change(method: "POST" | "DELETE", id: string) {
    setBusy(true);
    setError("");
    try {
      await api(method === "POST" ? "POST /api/search/models" : "DELETE /api/search/models", { body: { id } });
      await search.reload();
      choose("");
      setCustom("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Models">
      <div className="grid gap-2 p-3">
        <Combobox items={options} value={selected} disabled={busy || !!next}
          onValueChange={id => { choose(id); setError(""); }}
          filter={(m, query) => (m.label + " " + m.value).toLowerCase().includes(query.toLowerCase())}
          createLabel={query => `Use model ID “${query}”`}
          onCreate={id => {
            setCustom(id);
            return { value: id, label: id };
          }}>
          <ComboboxInput icon={BoxIcon} aria-label="Search model" placeholder="Search or enter a Hugging Face model ID" />
          <ComboboxContent>
            <ComboboxList>{item => {
              const id = typeof item === "string" ? item : item.value;
              const m = models.find(m => m.id === id);
              return <ComboboxItem value={id}>
                <span className="flex-1 truncate">{m?.name ?? id}</span>
                <span className="text-muted-foreground text-xs">{m?.active ? "Active" : m?.installed ? "Installed" : ""}</span>
              </ComboboxItem>;
            }}</ComboboxList>
          </ComboboxContent>
        </Combobox>
        {selected && !next && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate" title={selected}>{selected}</span>
            {model && <Modalities media={model.media} />}
            {model?.bytes !== undefined && bytes(model.bytes)}
            {model?.active ? <Badge variant="dot" color="accent">Active</Badge> : <>
              <Button size="compact" disabled={busy} leadingIcon={model?.installed ? undefined : DownloadIcon} onClick={() => change("POST", selected)}>
                {model?.installed ? "Use" : "Download"}
              </Button>
              {model?.installed && <Confirm label="Remove" question={`Remove ${model.name}?`} description={`Deletes its ${bytes(model.bytes ?? 0)} of model files and index.`} onConfirm={() => change("DELETE", selected)} />}
            </>}
          </div>
        )}
        {next && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">{models.find(m => m.id === next.id)?.name ?? next.id}</span>
          {next.error ? <IconButton label="Retry" onClick={() => change("POST", next.id)}><RotateCwIcon /></IconButton>
            : progress ? <><Bar {...progress} />{next.download ? `${bytes(progress.done)} of ${bytes(progress.total)}` : `${number.format(progress.done)} of ${number.format(progress.total)}`}</>
            : <Spinner className="size-4" />}
          <StopButton label="Cancel" onClick={() => change("DELETE", next.id)} />
        </div>}
        {(error || next?.error) && <p role="alert" className="break-words text-destructive-foreground text-sm">{error || next?.error}</p>}
      </div>
    </Section>
  );
}

/** One engine: its index progress, its last error and the settings it declares. */
export function EnginePane({ engine: e, search }: { engine: Engine; search: Search }) {
  const failed = e.enabled && !e.progress && e.error;
  return (
    <Pane
      icon={<EngineIcon engine={e} />}
      title={e.name}
      meta={
        e.progress && (
          <span className="flex items-center gap-2 text-muted-foreground text-sm tabular-nums">
            <Bar {...e.progress} />
            <span className="whitespace-nowrap">
              {number.format(e.progress.done)} of {number.format(e.progress.total)}
              {e.progress.eta !== undefined && ` (${duration(e.progress.eta)} left)`}
            </span>
            <StopButton label="Stop indexing" onClick={() => api("POST /api/search/cancel", { body: { engine: e.id } }).then(search.reload)} />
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
      {e.id === "semantic" && search.semantic && <Models engine={e} search={search} />}
      {e.settings?.length ? (
        <Section title="Settings">
          <Fields fields={e.settings} values={e.values} onChange={(body) => api("PUT /api/plugins/:id/settings", { id: e.id, body }).then(search.reload)} />
        </Section>
      ) : e.id !== "semantic" && (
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
