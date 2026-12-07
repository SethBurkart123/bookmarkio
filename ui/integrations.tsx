import {
  ArrowBigUpIcon,
  BookmarkIcon,
  CheckIcon,
  CirclePauseIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  FileCodeIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  HeartIcon,
  ListIcon,
  LogInIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Repeat2Icon,
  StarIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import type { Account, Api, AppEvent, MediaPolicy, Source } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, IconButton, MediaControls, Pane, Section, SettingRow } from "./controls.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type Plugin = { id: string; name: string; loginUrl?: string };
export type Update = (id: string, body: Api["PATCH /api/accounts/:id"]["in"]) => void;
type Props = { plugin: Plugin; accounts: Account[]; waiting: string[]; update: Update; signIn(a: Account): void; apply(e: AppEvent): void };

const FEED_ICONS: Record<string, LucideIcon> = {
  bookmarks: BookmarkIcon,
  saved: BookmarkIcon,
  likes: HeartIcon,
  favorites: StarIcon,
  favourites: StarIcon,
  reposts: Repeat2Icon,
  upvoted: ArrowBigUpIcon,
  WL: ClockIcon,
  LL: ThumbsUpIcon,
};

/** One platform: what its account is doing, what it saves, its media rules and its accounts. */
export function Platform({ plugin, accounts: own, waiting, update, signIn, apply }: Props) {
  const [selected, setSelected] = useState<string>();
  const [global, setGlobal] = useState<MediaPolicy>();
  useEffect(() => void api("GET /api/media/policy").then(setGlobal), []);
  const a = own.find((x) => x.id === selected) ?? own[0];
  const connect = () => api("POST /api/accounts", { body: { plugin: plugin.id } }).then(signIn);

  if (!a)
    return (
      <Empty>
        <EmptyMedia variant="icon">
          <SiteIcon plugin={plugin} />
        </EmptyMedia>
        <EmptyTitle>{plugin.name}</EmptyTitle>
        {plugin.loginUrl ? (
          <EmptyContent>
            <Button onClick={connect}>
              <LogInIcon />
              Connect
            </Button>
          </EmptyContent>
        ) : (
          <EmptyDescription>Links you add are saved here.</EmptyDescription>
        )}
      </Empty>
    );

  const id = a.id;
  const [error, ...trace] = a.lastError?.split("\n") ?? [];
  const toggleFeed = (feed: string, on: boolean) => update(id, { feedsOff: on ? a.feedsOff?.filter((x) => x !== feed) : [...(a.feedsOff ?? []), feed] });
  const synced = a.lastSyncedAt && `Synced ${ago(a.lastSyncedAt)}`;
  const busy = a.status === "syncing" || waiting.includes(id);
  const remove = (x: Account, name: string) => (
    <Confirm
      label="Remove account"
      question={`Remove ${name}?`}
      description={`Deletes its posts with their tags and notes, and its saved media. Nothing changes on ${plugin.name}.`}
      onConfirm={() => api("DELETE /api/accounts/:id", { id: x.id }).then(() => apply({ type: "account.deleted", id: x.id }))}
    />
  );

  return (
    <Pane
      icon={<SiteIcon plugin={plugin} />}
      title={plugin.name}
      meta={
        a.status === "needs_auth" || a.status === "paused" ? (
          synced && <p className="text-muted-foreground text-sm tabular-nums">{synced}</p>
        ) : (
          <Button variant="ghost" size="xs" className="-ms-2 text-muted-foreground tabular-nums" disabled={busy} onClick={() => api("POST /api/accounts/:id/sync", { id })}>
            {busy ? <Spinner /> : <RefreshCwIcon />}
            {synced || "Sync now"}
          </Button>
        )
      }
      actions={
        a.status === "needs_auth" ? (
          <Button loading={waiting.includes(id)} onClick={() => api("POST /api/accounts/:id/signin", { id }).then(() => signIn(a))}>
            <LogInIcon />
            Sign in
          </Button>
        ) : (
          a.status === "paused" && (
            <>
              <IconButton label="Resume" onClick={() => api("POST /api/accounts/:id/resume", { id })}>
                <PlayIcon />
              </IconButton>
              <CopyButton text={() => fixPrompt(a)}>Copy fix prompt</CopyButton>
            </>
          )
        )
      }
    >
      {own.length > 1 && (
        <Tabs value={a.id} onValueChange={setSelected}>
          <TabsList>
            {own.map((x) => (
              <TabsTab key={x.id} value={x.id}>
                {x.id}
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
      )}

      {error && (
        <Alert variant={a.status === "paused" ? "error" : "warning"}>
          {a.status === "paused" ? <CirclePauseIcon /> : <TriangleAlertIcon />}
          <AlertTitle className="[overflow-wrap:anywhere]">{error}</AlertTitle>
          {trace.length > 0 && (
            <AlertDescription>
              <pre className="max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{trace.map((line) => line.trim()).join("\n")}</pre>
            </AlertDescription>
          )}
        </Alert>
      )}

      <Section title="What to save">
        {a.feeds?.length ? (
          a.feeds.map((f) => {
            const Icon = FEED_ICONS[f.id] ?? ListIcon;
            return (
              <SettingRow key={f.id} as="label" icon={<Icon />} label={f.name}>
                <Switch checked={!a.feedsOff?.includes(f.id)} onCheckedChange={(on) => toggleFeed(f.id, on)} />
              </SettingRow>
            );
          })
        ) : (
          <p className="px-4 py-3.5 text-muted-foreground text-sm">Lists appear after the first sync.</p>
        )}
      </Section>

      {global && (
        <Section
          title="Media"
          action={
            a.media && (
              <IconButton label="Use Storage settings" size="icon-sm" onClick={() => update(id, { media: null })}>
                <RotateCcwIcon />
              </IconButton>
            )
          }
        >
          <MediaControls policy={a.media ?? global} onChange={(media) => update(id, { media })} />
        </Section>
      )}

      {own.length > 1 && (
        <Section title="Accounts">
          {own.map((x) => (
            <SettingRow key={x.id} label={<span className="font-medium">{x.id}</span>} className="pe-2">
              <Switch checked={x.enabled} aria-label={`Sync ${x.id}`} onCheckedChange={(enabled) => update(x.id, { enabled })} />
              {remove(x, x.id)}
            </SettingRow>
          ))}
        </Section>
      )}

      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={connect}>
          <PlusIcon />
          Add account
        </Button>
        {own.length === 1 && remove(a, plugin.name)}
      </div>
    </Pane>
  );
}

/** What a platform's nav row shows after its name: its worst problem, else that it is busy, else nothing. */
export function cue(own: Account[], waiting: string[]): ReactNode {
  const busy = (a: Account) => a.status === "syncing" || waiting.includes(a.id);
  if (own.some((a) => a.status === "paused")) return <CirclePauseIcon role="img" aria-label="Paused" className="size-4 shrink-0 text-destructive" />;
  if (own.some((a) => !busy(a) && (a.status === "needs_auth" || a.lastError)))
    return <TriangleAlertIcon role="img" aria-label="Needs attention" className="size-4 shrink-0 text-warning" />;
  if (own.some(busy)) return <Spinner className="size-4 shrink-0 text-muted-foreground" />;
}

/** The favicon of the site the plugin signs in to, with its initial behind it for when that fails to load. */
export function SiteIcon({ plugin }: { plugin: Plugin }) {
  // A login page on another host (YouTube's is accounts.google.com) names the site it returns to in a query value.
  if (!plugin.loginUrl) return <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />;
  const url = new URL(plugin.loginUrl);
  const site = new URL([...url.searchParams.values()].find((v) => /^https?:\/\//.test(v)) ?? url).origin;
  return (
    <span aria-hidden className="relative grid size-4 shrink-0 place-items-center rounded-sm bg-muted font-semibold text-[10px] text-muted-foreground uppercase">
      {plugin.name[0]}
      <img src={`${site}/favicon.ico`} alt="" className="absolute inset-0 size-full rounded-sm" onError={(e) => e.currentTarget.remove()} />
    </span>
  );
}

function CopyButton({ text, children, ...props }: { text(): string; children: ReactNode } & ComponentProps<typeof Button>) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <Button {...props} onClick={copy}>
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? "Copied" : children}
    </Button>
  );
}

/** Add a platform: install one from a Git source, add a folder or file of plugins, or have an agent build one. */
export function AddPlatform({ onInstalled }: { onInstalled(id: string): void }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState<string>(); // what is loading: "add", "refresh" or an install's key
  const [site, setSite] = useState("");
  useEffect(() => void api("GET /api/sources").then(setSources), []);

  // Settings' platform list reloads on window focus, and a changed source can change it.
  const changed = (next: Source[]) => {
    setSources(next);
    dispatchEvent(new Event("focus"));
  };
  const reload = () => api("GET /api/sources").then(changed);
  const run = (key: string, work: Promise<unknown>) => {
    setBusy(key);
    return work.finally(() => setBusy(undefined));
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    run("add", api("POST /api/sources", { body: { location } }).then(() => setLocation("")).then(reload));
  };
  const install = (key: string, source: Source, id: string) =>
    run(key, api("POST /api/plugins/install", { body: { location: source.location, id } }).then(reload).then(() => onInstalled(id)));

  const available = sources.flatMap((s) => s.plugins.filter((p) => p.state === "available" || p.state === "update").map((p) => ({ ...p, source: s, key: `${s.location} ${p.id}` })));
  const hasGit = sources.some((s) => s.kind === "git");
  return (
    <Pane icon={<PlusIcon />} title="Add platform" meta={<p className="text-muted-foreground text-sm">A plugin can read the accounts you sign in to. Only add sources you trust.</p>}>

      {available.length > 0 && (
        <Section title="Available">
          {available.map(({ source, key, ...p }) => (
            <SettingRow
              key={key}
              icon={<SiteIcon plugin={{ id: p.id, name: p.name, loginUrl: p.site }} />}
              label={<TwoLines first={p.name} second={p.description} />}
              className="pe-3"
            >
              <Button variant="outline" size="sm" loading={busy === key} onClick={() => install(key, source, p.id)}>
                {p.state === "update" ? <RefreshCwIcon /> : <DownloadIcon />}
                {p.state === "update" ? "Update" : "Install"}
              </Button>
            </SettingRow>
          ))}
        </Section>
      )}

      <Section
        title="Sources"
        action={
          hasGit && (
            <IconButton label="Check sources for updates" size="icon-sm" loading={busy === "refresh"} onClick={() => run("refresh", api("POST /api/sources/refresh").then(changed))}>
              <RefreshCwIcon />
            </IconButton>
          )
        }
      >
        {sources.map((s) => {
          const Icon = s.error ? TriangleAlertIcon : SOURCE_ICONS[s.kind];
          return (
            <SettingRow
              key={s.location}
              icon={<Icon className={cn(s.error && "text-warning!")} />}
              label={<TwoLines first={s.name} second={s.error ?? s.location} warn={!!s.error} />}
              className="pe-2"
            >
              {s.kind !== "git" && <Badge variant="outline">Live</Badge>}
              {s.removable ? (
                <Confirm
                  label="Remove"
                  question={`Remove ${s.name}?`}
                  description={s.kind === "git" ? "Plugins you installed from it stay." : "Its plugins stop loading. Accounts that use them stay."}
                  onConfirm={() => api("DELETE /api/sources", { body: { location: s.location } }).then(reload)}
                />
              ) : (
                <span className="size-8 sm:size-7" /> // keeps the badges in one column
              )}
            </SettingRow>
          );
        })}
        <form className="flex items-center gap-2 p-2 ps-4" onSubmit={add}>
          <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
          <Input
            aria-label="Folder, plugin file or Git URL"
            placeholder="Folder, plugin file or Git URL"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="flex-1 border-0 bg-transparent shadow-none before:hidden dark:bg-transparent"
          />
          <Button type="submit" size="sm" disabled={!location.trim()} loading={busy === "add"}>
            Add
          </Button>
        </form>
      </Section>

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
          <CopyButton variant="outline" size="sm" disabled={!site.trim()} text={() => platformPrompt(site.trim())}>
            Copy prompt
          </CopyButton>
        </div>
        <pre className="whitespace-pre-wrap bg-muted/40 p-4 font-mono text-muted-foreground text-xs leading-5 [overflow-wrap:anywhere]">{platformPrompt(site.trim() || "…")}</pre>
      </Section>
    </Pane>
  );
}

const SOURCE_ICONS: Record<Source["kind"], LucideIcon> = { folder: FolderIcon, file: FileCodeIcon, git: GitBranchIcon };

function TwoLines({ first, second, warn }: { first: string; second?: string; warn?: boolean }) {
  return (
    <span className="grid">
      <span className="truncate font-medium">{first}</span>
      {second && <span className={cn("truncate text-muted-foreground text-xs", warn && "text-warning-foreground")}>{second}</span>}
    </span>
  );
}

const platformPrompt = (site: string) => `Add ${site} to bookmarkest as a new platform, so my saved posts there sync into it.

Use the bookmarkest MCP server at ${location.origin}/mcp (add it as an HTTP MCP server if you are not connected to it yet). Follow the "Add a new platform" procedure in its instructions step by step. When connect_account opens a browser window, tell me and I will sign in.`;

export function fixPrompt(a: Account) {
  return `My bookmarkest account "${a.id}" (plugin "${a.plugin}") is paused because its sync failed:

${a.lastError ?? "(no error recorded)"}

Repair the plugin using the bookmarkest MCP server at ${location.origin}/mcp. Follow this loop:
1. inspect_account "${a.id}": read the error, the last sync log and the plugin source.
2. capture: load the relevant page in the account's signed-in browser and look at its DOM, screenshot and JSON responses.
3. write_plugin: rewrite the plugin to match what the platform sends now.
4. test_sync "${a.id}": dry-run it. If it errors or the items look wrong, go back to step 2.
5. resume_account "${a.id}": only once test_sync returns correct items.`;
}
