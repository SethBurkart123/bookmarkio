import {
  ArrowBigUpIcon,
  BookmarkIcon,
  CheckIcon,
  CirclePauseIcon,
  ClockIcon,
  CopyIcon,
  GaugeIcon,
  HeartIcon,
  ListIcon,
  Link2Icon,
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
import { cloneElement, useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { accountName, COMPLETE_PER_RUN, type Account, type Api, type AppEvent, type MediaPolicy, type SettingField, type Settings } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, Fields, IconButton, MediaControls, Pane, Section, SettingRow } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type Plugin = { id: string; name: string; loginUrl?: string; canFetch?: boolean; full?: string[]; settings?: SettingField[]; values?: Settings };
export type Update = (id: string, body: Api["PATCH /api/accounts/:id"]["in"]) => void;
/** all and plugins: every platform's, to offer and show shared sign-ins. */
type Props = { plugin: Plugin; accounts: Api["GET /api/accounts"]["out"]; all: Account[]; plugins: Plugin[]; waiting: string[]; update: Update; signIn(a: Account): void; apply(e: AppEvent): void };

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
export function Platform({ plugin, accounts: own, all, plugins, waiting, update, signIn, apply }: Props) {
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [global, setGlobal] = useState<MediaPolicy>();
  useEffect(() => void api("GET /api/media/policy").then(setGlobal), []);
  const a = own.find((x) => x.id === selected) ?? own[0];
  const connect = (profile?: string) => api("POST /api/accounts", { body: { plugin: plugin.id, profile } }).then(signIn);
  const nameOf = (x: Account) => accountName(x, plugins.find((p) => p.id === x.plugin)?.name ?? x.plugin);

  const connectButton = (
    <SignInMenu plugin={plugin.id} accounts={all} plugins={plugins} onPick={connect}>
      <Button>
        <LogInIcon />
        Connect
      </Button>
    </SignInMenu>
  );
  // The plugin list reloads on window focus, which brings the saved values back.
  const settings = !!plugin.settings?.length && (
    <Section title="Settings">
      <Fields fields={plugin.settings} values={plugin.values ?? {}} onChange={(body) => api("PUT /api/plugins/:id/settings", { id: plugin.id, body }).then(() => dispatchEvent(new Event("focus")))} />
    </Section>
  );

  if (!a)
    return settings ? (
      <Pane icon={<PlatformIcon plugin={plugin} />} title={plugin.name} actions={plugin.loginUrl && connectButton}>
        {settings}
      </Pane>
    ) : (
      <Empty>
        <EmptyMedia variant="icon">
          <PlatformIcon plugin={plugin} />
        </EmptyMedia>
        <EmptyTitle>{plugin.name}</EmptyTitle>
        {plugin.loginUrl ? (
          <EmptyContent>{connectButton}</EmptyContent>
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
      icon={<PlatformIcon plugin={plugin} />}
      title={plugin.name}
      actions={
        a.status === "paused" && (
          <>
            <IconButton label="Resume" onClick={() => api("POST /api/accounts/:id/resume", { id })}>
              <PlayIcon />
            </IconButton>
            <CopyButton text={() => fixPrompt(a)}>Copy fix prompt</CopyButton>
          </>
        )
      }
    >
      <section className="grid gap-2">
        <Card className="divide-y">
          {own.map((x) => {
            const name = nameOf(x);
            const shared = all.filter((y) => y.profile === x.profile && y.id !== x.id);
            const busy = x.status === "syncing" || waiting.includes(x.id);
            const status = STATUS[x.status];
            return (
              <div key={x.id} onClick={() => setSelected(x.id)} className={cn("flex min-h-12 items-center gap-3 ps-4 pe-2 text-sm", own.length > 1 && x.id === a.id && "bg-accent/50")}>
                {x.identity?.avatar ? (
                  <img src={x.identity.avatar} alt="" className="-mx-1 size-6 shrink-0 rounded-full bg-muted" />
                ) : (
                  <span className="-mx-1 grid size-6 shrink-0 place-items-center">
                    <PlatformIcon plugin={plugin} />
                  </span>
                )}
                {editing === x.id ? (
                  <Input
                    size="sm"
                    autoFocus
                    aria-label="Name"
                    defaultValue={name}
                    className="min-w-0 flex-1"
                    onBlur={() => setEditing(undefined)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") e.stopPropagation(); // closes the field, not the settings dialog
                      if (e.key === "Enter") update(x.id, { label: e.currentTarget.value === accountName({ ...x, label: undefined }, plugin.name) ? "" : e.currentTarget.value });
                      if (e.key === "Enter" || e.key === "Escape") setEditing(undefined);
                    }}
                  />
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <button type="button" aria-current={own.length > 1 && x.id === a.id} onClick={() => setEditing(x.id)} className="truncate font-medium outline-none hover:underline focus-visible:underline">
                      {name}
                    </button>
                    {x.label && x.identity && <span className="truncate text-muted-foreground">{x.identity.handle ?? x.identity.name}</span>}
                    {!x.label && x.identity?.handle && <span className="truncate text-muted-foreground">{x.identity.handle}</span>}
                    {shared.length > 0 && (
                      <Cue label={`Same sign-in as ${shared.map(nameOf).join(", ")}`}>
                        <Link2Icon className="size-4 text-muted-foreground" />
                      </Cue>
                    )}
                    {status && (
                      <Cue label={status.label}>
                        <status.icon className={cn("size-4", status.color)} />
                      </Cue>
                    )}
                  </span>
                )}
                <span className="flex items-center gap-1 text-muted-foreground text-sm tabular-nums" aria-label={`${x.count} saved`}>
                  <BookmarkIcon className="size-3.5" />
                  {x.count.toLocaleString()}
                </span>
                {x.status === "needs_auth" ? (
                  <Button variant="outline" size="sm" loading={waiting.includes(x.id)} onClick={() => api("POST /api/accounts/:id/signin", { id: x.id }).then(() => signIn(x))}>
                    <LogInIcon />
                    Sign in again
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" className="text-muted-foreground tabular-nums" disabled={busy || !!status} onClick={() => api("POST /api/accounts/:id/sync", { id: x.id })}>
                    {busy ? <Spinner /> : <RefreshCwIcon />}
                    {x.lastSyncedAt ? ago(x.lastSyncedAt) : "Sync now"}
                  </Button>
                )}
                {own.length > 1 && <Switch checked={x.enabled} aria-label={`Sync ${name}`} onCheckedChange={(enabled) => update(x.id, { enabled })} />}
                {remove(x, name)}
              </div>
            );
          })}
        </Card>
        <SignInMenu plugin={plugin.id} accounts={all} plugins={plugins} onPick={connect}>
          <Button variant="ghost" size="sm" className="justify-self-start text-muted-foreground">
            <PlusIcon />
            Add account
          </Button>
        </SignInMenu>
      </section>

      {error && a.status !== "syncing" && (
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

      {settings}
    </Pane>
  );
}

const Chip = ({ className, children }: { className?: string; children: ReactNode }) => (
  <span className={cn("inline-flex h-5 items-center gap-1 rounded-md bg-muted px-1.5 text-foreground/80 text-xs [&>svg]:size-3", className)}>{children}</span>
);

/** An icon whose meaning is its tooltip. */
const Cue = ({ label, children }: { label: string; children: ReactElement }) => (
  <Tooltip>
    <TooltipTrigger render={<span role="img" aria-label={label} className="flex shrink-0" />}>{children}</TooltipTrigger>
    <TooltipPopup>{label}</TooltipPopup>
  </Tooltip>
);

/**
 * Picks where a new account of the plugin signs in: an existing sign-in (so a shared login like Google is one click) or a new one.
 * Sign-ins are the browser profiles of other platforms' accounts, the most recently synced first; with none, the button picks a new one.
 */
export function SignInMenu({ plugin, accounts, plugins, onPick, children }: { plugin: string; accounts: Account[]; plugins: Plugin[]; onPick(profile?: string): void; children: ReactElement<{ onClick?(): void }> }) {
  const platform = (id: string) => plugins.find((p) => p.id === id) ?? { id, name: id };
  const latest = (on: Account[]) => on.map((a) => a.lastSyncedAt ?? "").sort().at(-1)!;
  const signIns = [...Map.groupBy(accounts, (a) => a.profile)]
    .filter(([, on]) => !on.some((a) => a.plugin === plugin))
    .sort(([, x], [, y]) => latest(y).localeCompare(latest(x)));
  if (!signIns.length) return cloneElement(children, { onClick: () => onPick() });
  return (
    <DropdownMenu>
      <DropdownTrigger render={children} />
      <DropdownContent className="min-w-64">
        <DropdownLabel>Existing sign-ins</DropdownLabel>
        {signIns.map(([profile, on], i) => (
          <MenuItem
            key={profile}
            index={i}
            label={on.map((a) => accountName(a, platform(a.plugin).name)).join(", ")}
            leading={<span className="flex gap-1">{on.map((a) => <PlatformIcon key={a.id} plugin={platform(a.plugin)} />)}</span>}
            onSelect={() => onPick(profile)}
          />
        ))}
        <DropdownSeparator />
        <MenuItem index={signIns.length} icon={PlusIcon} label="New sign-in" onSelect={() => onPick()} />
      </DropdownContent>
    </DropdownMenu>
  );
}

const STATUS: Partial<Record<Account["status"], { icon: LucideIcon; label: string; color: string }>> = {
  needs_auth: { icon: TriangleAlertIcon, label: "Signed out — sign in again", color: "text-warning" },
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
