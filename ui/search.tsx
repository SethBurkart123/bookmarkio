import { RotateCwIcon, SearchIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SearchState } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Fields, IconButton, Pane, Section, SettingRow } from "./controls.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/fluid/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const number = new Intl.NumberFormat();

/** Which engines answer a search, the re-ranker, and the settings each of them declares. */
export function Search() {
  const [state, setState] = useState<SearchState>();
  const load = () => api("GET /api/search").then(setState);
  useEffect(() => {
    load();
    const onState = (e: Event) => setState((e as CustomEvent<SearchState>).detail);
    addEventListener("bookmarkest:engines", onState);
    return () => removeEventListener("bookmarkest:engines", onState);
  }, []);

  const set = (body: { engines?: string[]; reranker?: string | null }) => api("PUT /api/search", { body }).then(setState);
  const reranker = state?.rerankers.find((r) => r.id === state.reranker);
  const enabled = [...(state?.engines.filter((e) => e.enabled) ?? []), ...(reranker ? [reranker] : [])];

  return (
    <Pane icon={<SearchIcon />} title="Search">
      <Section title="Engines">
        {state ? (
          state.engines.map((e) => (
            <SettingRow
              key={e.id}
              label={
                <span className="flex items-center gap-2">
                  <span className={cn("truncate font-medium", !e.enabled && "text-muted-foreground")}>{e.name}</span>
                  {e.enabled && !e.progress && e.error && (
                    <Tooltip>
                      <TooltipTrigger render={<span className="flex shrink-0" />}>
                        <TriangleAlertIcon role="img" aria-label="Failed" className="size-4 text-warning" />
                      </TooltipTrigger>
                      <TooltipPopup>{e.error}</TooltipPopup>
                    </Tooltip>
                  )}
                </span>
              }
            >
              {e.progress ? (
                <>
                  <span className="text-muted-foreground text-sm tabular-nums">
                    {number.format(e.progress.done)} of {number.format(e.progress.total)}
                  </span>
                  <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted max-sm:hidden">
                    <span className="block h-full rounded-full bg-brand/70" style={{ width: `${(e.progress.done / e.progress.total) * 100}%` }} />
                  </span>
                  <IconButton label="Stop indexing" variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={() => api("POST /api/search/cancel", { body: { engine: e.id } }).then(load)}>
                    <XIcon />
                  </IconButton>
                </>
              ) : (
                e.enabled && (
                  <IconButton label="Rebuild index" variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={() => api("POST /api/search/reindex", { body: { engine: e.id } }).then(load)}>
                    <RotateCwIcon />
                  </IconButton>
                )
              )}
              <Switch
                checked={e.enabled}
                aria-label={e.name}
                onCheckedChange={(on) => set({ engines: state.engines.filter((x) => (x.id === e.id ? on : x.enabled)).map((x) => x.id) })}
              />
            </SettingRow>
          ))
        ) : (
          <Skeleton className="h-12 rounded-2xl" />
        )}
      </Section>

      {!!state?.rerankers.length && (
        <Section title="Re-ranker">
          <SettingRow as="label" label="Reorder top results with">
            <Select size="compact" value={state.reranker ?? ""} onValueChange={(id) => set({ reranker: id || null })}>
              <SelectTrigger aria-label="Re-ranker" placeholder="None" />
              <SelectContent>
                <SelectItem value="" index={0}>
                  None
                </SelectItem>
                {state.rerankers.map((r, i) => (
                  <SelectItem key={r.id} value={r.id} index={i + 1}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
        </Section>
      )}

      {enabled.map(
        (p) =>
          !!p.settings?.length && (
            <Section key={p.id} title={p.name}>
              <Fields fields={p.settings} values={p.values} onChange={(body) => api("PUT /api/plugins/:id/settings", { id: p.id, body }).then(load)} />
            </Section>
          ),
      )}
    </Pane>
  );
}
