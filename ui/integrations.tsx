import {
  ArrowBigUpIcon,
  BookmarkIcon,
  CheckIcon,
  CirclePauseIcon,
  ClockIcon,
  CopyIcon,
  GaugeIcon,
  GlobeIcon,
  HeartIcon,
  ListIcon,
  LogInIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  Repeat2Icon,
  StarIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { COMPLETE_PER_RUN, type Account, type Api, type AppEvent, type MediaPolicy } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, IconButton, MediaControls, Pane, Section, SettingRow } from "./controls.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type Plugin = { id: string; name: string; loginUrl?: string; canFetch?: boolean; full?: string[] };
export type Update = (id: string, body: Api["PATCH /api/accounts/:id"]["in"]) => void;
type Props = { plugin: Plugin; accounts: Api["GET /api/accounts"]["out"]; waiting: string[]; update: Update; signIn(a: Account): void; apply(e: AppEvent): void };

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
      <section className="grid gap-2">
        <Card className="divide-y">
          {own.map((x) => {
            const name = x.identity?.name ?? plugin.name;
            const busy = x.status === "syncing" || waiting.includes(x.id);
            const status = STATUS[x.status];
            return (
              <div key={x.id} className={cn("flex min-h-12 items-center gap-3 ps-4 pe-2", own.length > 1 && x.id === a.id && "bg-accent/50")}>
                <button
                  type="button"
                  aria-current={own.length > 1 && x.id === a.id}
                  onClick={() => setSelected(x.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-start text-sm outline-none focus-visible:underline"
                >
                  {x.identity?.avatar ? (
                    <img src={x.identity.avatar} alt="" className="-mx-1 size-6 shrink-0 rounded-full bg-muted" />
                  ) : (
                    <span className="-mx-1 grid size-6 shrink-0 place-items-center">
                      <SiteIcon plugin={plugin} />
                    </span>
                  )}
                  <span className="truncate">
                    <span className="font-medium">{name}</span>
                    {x.identity?.handle && <span className="ms-1.5 text-muted-foreground">{x.identity.handle}</span>}
                  </span>
                  {status && (
                    <Tooltip>
                      <TooltipTrigger render={<span className="flex shrink-0" />}>
                        <status.icon role="img" aria-label={status.label} className={cn("size-4", status.color)} />
                      </TooltipTrigger>
                      <TooltipPopup>{status.label}</TooltipPopup>
                    </Tooltip>
                  )}
                </button>
                <span className="flex items-center gap-1 text-muted-foreground text-sm tabular-nums" aria-label={`${x.count} saved`}>
                  <BookmarkIcon className="size-3.5" />
                  {x.count.toLocaleString()}
                </span>
                <Button variant="ghost" size="sm" className="text-muted-foreground tabular-nums" disabled={busy || !!status} onClick={() => api("POST /api/accounts/:id/sync", { id: x.id })}>
                  {busy ? <Spinner /> : <RefreshCwIcon />}
                  {x.lastSyncedAt ? ago(x.lastSyncedAt) : "Sync now"}
                </Button>
                {own.length > 1 && <Switch checked={x.enabled} aria-label={`Sync ${name}`} onCheckedChange={(enabled) => update(x.id, { enabled })} />}
                {remove(x, name)}
              </div>
            );
          })}
        </Card>
        <Button variant="ghost" size="sm" className="justify-self-start text-muted-foreground" onClick={connect}>
          <PlusIcon />
          Add account
        </Button>
      </section>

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
        {plugin.full && (
          <SettingRow
            as="label"
            icon={<ScrollTextIcon />}
            label={
              <>
                Load full posts
                <span className="mt-1.5 flex flex-wrap gap-1 whitespace-normal">
                  {plugin.full.map((what) => (
                    <Chip key={what}>{what}</Chip>
                  ))}
                  <Chip className="text-muted-foreground">
                    <GaugeIcon />
                    {COMPLETE_PER_RUN} per sync
                  </Chip>
                </span>
              </>
            }
          >
            <Switch checked={!!a.full} onCheckedChange={(full) => update(id, { full })} />
          </SettingRow>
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
    </Pane>
  );
}

const Chip = ({ className, children }: { className?: string; children: ReactNode }) => (
  <span className={cn("inline-flex h-5 items-center gap-1 rounded-md bg-muted px-1.5 text-foreground/80 text-xs [&>svg]:size-3", className)}>{children}</span>
);

const STATUS: Partial<Record<Account["status"], { icon: LucideIcon; label: string; color: string }>> = {
  needs_auth: { icon: TriangleAlertIcon, label: "Signed out", color: "text-warning" },
  paused: { icon: CirclePauseIcon, label: "Paused", color: "text-destructive" },
};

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

export function CopyButton({ text, children, ...props }: { text(): string; children: ReactNode } & ComponentProps<typeof Button>) {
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
