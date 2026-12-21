import { CheckIcon, DownloadIcon, FileCodeIcon, FolderIcon, GitBranchIcon, GlobeIcon, LogInIcon, PlusIcon, RefreshCwIcon, SearchIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Account, Source } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Confirm, ConfirmPopup, IconButton, Pane, Section } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import { CopyButton, SignInMenu, type Plugin } from "./integrations.tsx";
import { EngineIcon } from "./search.tsx";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { Card } from "@/components/fluid/card";
import { Input } from "@/components/fluid/input";
import { cn } from "@/lib/utils";

/** search: offers the search plugins instead, and no agent prompt. plugins: what already loads of that kind. */
type Props = { search?: boolean; plugins: Plugin[]; accounts: Account[]; open(id: string): void; signIn(a: Account): void };
type Entry = Source["plugins"][number] & { source: Source };

/** Add platform: every platform the sources offer, then the sources, then a prompt for an agent to build one. */
export function AddPlatform({ search, plugins, accounts, open, signIn }: Props) {
  const [sources, setSources] = useState<Source[]>([]);
  const [busy, setBusy] = useState<string>(); // what is loading: "add", "refresh" or a platform id
  const [failed, setFailed] = useState<{ key: string; message: string }>(); // the last thing that failed, keyed like busy
  const [confirming, setConfirming] = useState(false);
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [site, setSite] = useState("");
  const sourceField = useRef<HTMLInputElement>(null);
  useEffect(() => void api("GET /api/sources").then(setSources), []);

  // Settings' platform list reloads on window focus, and a changed source can change it.
  const changed = (next: Source[]) => {
    setSources(next);
    dispatchEvent(new Event("focus"));
  };
  const reload = () => api("GET /api/sources").then(changed);
  const run = (key: string, work: Promise<unknown>) => {
    setBusy(key);
    setFailed(undefined);
    return work.catch((e: Error) => setFailed({ key, message: e.message })).finally(() => setBusy(undefined));
  };
  const add = () => {
    setConfirming(false);
    run("add", api("POST /api/sources", { body: { location } }).then(() => setLocation("")).then(reload));
  };
  const install = (p: Entry) => run(p.id, api("POST /api/plugins/install", { body: { location: p.source.location, id: p.id } }).then(reload).then(() => open(p.id)));
  const connect = (id: string, profile?: string) =>
    run(id, api("POST /api/accounts", { body: { plugin: id, profile } }).then((a) => {
      signIn(a);
      open(id);
    }));

  // One entry per id: a Git source's copy replaces the file it installed, but an id that already loads is not offered again.
  const entries = new Map<string, Entry>();
  for (const source of sources)
    for (const p of source.plugins)
      if (p.state !== "shadowed" && !(p.state === "available" && entries.has(p.id))) entries.set(p.id, { ...entries.get(p.id), ...p, source });
  const all = [...entries.values()].filter((p) => (p.kind === "search") === !!search && plugins.find((x) => x.id === p.id)?.available !== false).sort((a, b) => a.name.localeCompare(b.name));
  const shown = all.filter((p) => `${p.name} ${p.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const manySources = new Set(all.map((p) => p.source)).size > 1;

  const action = (p: Entry, loaded?: Plugin) => {
    if (p.state === "available" || p.state === "update")
      return (
        <Button variant="tertiary" size="compact" leadingIcon={p.state === "update" ? RefreshCwIcon : DownloadIcon} loading={busy === p.id} onClick={() => install(p)}>
          {p.state === "update" ? "Update" : "Install"}
        </Button>
      );
    // Its pane recommends the extension first, before any background sign-in.
    if (loaded?.canCapture && !accounts.some((a) => a.plugin === p.id))
      return (
        <Button variant="tertiary" size="compact" onClick={() => open(p.id)}>
          Set up
        </Button>
      );
    if (loaded?.loginUrl && !accounts.some((a) => a.plugin === p.id))
      return (
        <SignInMenu plugin={p.id} accounts={accounts} plugins={plugins} onPick={(profile) => connect(p.id, profile)}>
          <Button variant="tertiary" size="compact" leadingIcon={LogInIcon} loading={busy === p.id}>
            Connect
          </Button>
        </SignInMenu>
      );
    if (loaded?.canSync && !loaded.loginUrl && !accounts.some((a) => a.plugin === p.id))
      return (
        <Button variant="tertiary" size="compact" leadingIcon={PlusIcon} loading={busy === p.id} onClick={() => connect(p.id)}>
          Connect
        </Button>
      );
    if (loaded)
      return (
        <span className="flex items-center gap-1.5 text-muted-foreground text-sm">
          <CheckIcon className="size-4" />
          Added
        </span>
      );
  };

  return (
    <Pane icon={<PlusIcon />} title={search ? "Add search plugin" : "Add platform"}>
      <div className="grid gap-2">
        {all.length > 8 && (
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute start-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Filter" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} className="ps-9" />
          </div>
        )}
        <Card className="min-h-0 divide-y overflow-hidden rounded-xl border pb-0">
          {shown.map((p) => {
            const loaded = plugins.find((x) => x.id === p.id);
            return (
              <div key={p.id} className="relative flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-hover">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background">
                  {/* Not the catalogue's site icon: fetching it would tell that site who is browsing the catalogue. */}
                  {search ? <EngineIcon engine={loaded ?? p} /> : <PlatformIcon plugin={loaded ?? { ...p, site: undefined }} />}
                </span>
                <div className="grid w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-2">
                    {/* A platform that loads has a pane: the whole row opens it. */}
                    {loaded ? (
                      <button data-row type="button" onClick={() => open(p.id)} className="truncate text-start font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">
                        {p.name}
                      </button>
                    ) : (
                      <span className="truncate font-medium text-sm">{p.name}</span>
                    )}
                    {manySources && <span className="shrink-0 text-muted-foreground text-xs">{p.source.name}</span>}
                  </div>
                  {failed?.key === p.id ? (
                    <span className="truncate text-warning-foreground text-xs">{failed.message}</span>
                  ) : (
                    p.description && <span className="truncate text-muted-foreground text-xs">{p.description}</span>
                  )}
                </div>
                <div className="relative">{action(p, loaded)}</div>
              </div>
            );
          })}
          {query && !shown.length && <p className="px-4 py-3.5 text-muted-foreground text-sm">No match</p>}
          {!query && !all.some((p) => p.state === "available" || p.state === "update") && (
            <div className="flex min-h-12 items-center justify-between gap-3 py-2 ps-4 pe-3 text-muted-foreground text-sm">
              Nothing else to install yet
              <Button variant="ghost" size="compact" leadingIcon={PlusIcon} onClick={() => sourceField.current?.focus()}>
                Add a source
              </Button>
            </div>
          )}
        </Card>
      </div>

      <Section
        title="Plugin sources"
        action={
          sources.some((s) => s.kind === "git") && (
            <IconButton label="Check sources for updates" size="icon-sm" loading={busy === "refresh"} onClick={() => run("refresh", api("POST /api/sources/refresh").then(changed))}>
              <RefreshCwIcon />
            </IconButton>
          )
        }
      >
        {sources.map((s) => {
          const Icon = s.error ? TriangleAlertIcon : SOURCE_ICONS[s.kind];
          return (
            <div key={s.location} title={s.error ?? s.location} className="flex min-h-10 items-center gap-3 py-1 ps-4 pe-2 text-sm">
              <Icon className={cn("size-4 shrink-0 text-muted-foreground", s.error && "text-warning")} />
              <span className="shrink-0 font-medium">{s.name}</span>
              <Tail text={s.error ?? s.location} className={cn(s.error && "text-warning-foreground")} />
              {s.removable && (
                <Confirm
                  label="Remove"
                  question={`Remove ${s.name}?`}
                  description={s.kind === "git" ? "Plugins you installed from it stay." : "Its plugins stop loading. Accounts that use them stay."}
                  onConfirm={() => api("DELETE /api/sources", { body: { location: s.location } }).then(reload)}
                />
              )}
            </div>
          );
        })}
        <form
          className="flex items-center gap-2 p-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setConfirming(true);
          }}
        >
          <Input
            ref={sourceField}
            aria-label="Folder, plugin file or Git URL"
            placeholder="Folder, plugin file or Git URL"
            value={location}
            onChange={(e) => {
              setLocation(e.target.value);
              setFailed(undefined);
            }}
            className="flex-1 border-0 bg-transparent shadow-none before:hidden dark:bg-transparent"
          />
          <Button type="submit" size="compact" disabled={!location.trim()} loading={busy === "add"}>
            Add
          </Button>
        </form>
        {failed && !entries.has(failed.key) && <p className="px-4 py-3 text-destructive-foreground text-sm [overflow-wrap:anywhere]">{failed.message}</p>}
      </Section>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <ConfirmPopup question="Add this source?" description="Its plugins can read the accounts you sign in to. Only add sources you trust.">
          <Button onClick={add}>Add</Button>
        </ConfirmPopup>
      </AlertDialog>

      {!search && (
        <Section title="Build one with your agent">
          <div className="flex items-center gap-2 p-2 ps-4">
            <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
            <Input
              aria-label="Site"
              placeholder="youtube.com"
              value={site}
              onChange={(e) => setSite(e.target.value)}
              className="flex-1 border-0 bg-transparent shadow-none before:hidden dark:bg-transparent"
            />
            <CopyButton variant="tertiary" size="compact" disabled={!site.trim()} text={() => platformPrompt(site.trim())}>
              Copy prompt
            </CopyButton>
          </div>
          <pre className="whitespace-pre-wrap bg-muted/40 p-4 font-mono text-muted-foreground text-xs leading-5 [overflow-wrap:anywhere]">{platformPrompt(site.trim() || "…")}</pre>
        </Section>
      )}
    </Pane>
  );
}

const SOURCE_ICONS: Record<Source["kind"], LucideIcon> = { folder: FolderIcon, file: FileCodeIcon, git: GitBranchIcon };

/** A path or URL is named by its end (so is git's message about one), so it gives way from the middle. */
function Tail({ text, className }: { text: string; className?: string }) {
  const cut = text.lastIndexOf("/") + 1;
  return (
    <span className={cn("flex w-0 flex-1 text-muted-foreground", className)}>
      <span className="truncate">{text.slice(0, cut)}</span>
      <span className="shrink-0">{text.slice(cut)}</span>
    </span>
  );
}

const platformPrompt = (site: string) => `Add ${site} to Bookmarkio as a new platform, so my saved posts there sync into it.

Use the bookmarkio MCP server at ${location.origin}/mcp (if you are not connected to it yet, I will add it with an admin key from Bookmarkio Settings > AI connections). Follow the "Add a new signed-in platform" procedure in its instructions step by step. When manage_account({ action: "connect" }) opens a browser window, tell me and I will sign in.`;
