import {
  ArrowBigUpIcon,
  AwardIcon,
  BookIcon,
  BookmarkIcon,
  CalendarIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CirclePauseIcon,
  ClockIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  GaugeIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HeartIcon,
  ListIcon,
  Link2Icon,
  LinkIcon,
  LogInIcon,
  MapPinIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  MusicIcon,
  NavigationIcon,
  PackageIcon,
  PhoneIcon,
  PlayIcon,
  PlusIcon,
  PuzzleIcon,
  QuoteIcon,
  RefreshCwIcon,
  ReplyIcon,
  RotateCcwIcon,
  ScaleIcon,
  ScrollTextIcon,
  Repeat2Icon,
  StarIcon,
  TagIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  UploadIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { cloneElement, useEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { accountName, COMPLETE_PER_RUN, type Account, type Api, type AppEvent, type Feed, type IconName, type MediaPolicy, type SettingField, type Settings } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, Fields, IconButton, MediaControls, Pane, Section, SettingRow, SwapIcon, SwitchRow } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/fluid/badge";
import { Button } from "@/components/fluid/button";
import { Card } from "@/components/fluid/card";
import { Input } from "@/components/fluid/input";
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/fluid/switch";
import { Tooltip } from "@/components/fluid/tooltip";
import { toastManager } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

export type Plugin = { id: string; name: string; loginUrl?: string; canFetch?: boolean; canSync?: boolean; canImport?: boolean; browser?: boolean; available?: boolean; full?: string[]; settings?: SettingField[]; values?: Settings; canCapture?: boolean; captureFeeds?: Feed[] };
export type Update = (id: string, body: Api["PATCH /api/accounts/:id"]["in"]) => void;
/** all and plugins: every platform's, to offer and show shared sign-ins. */
type Props = { plugin: Plugin; accounts: Api["GET /api/accounts"]["out"]; all: Account[]; plugins: Plugin[]; waiting: string[]; update: Update; signIn(a: Account): void; apply(e: AppEvent): void };

/** A feed's icon: the plugin's own pick (Feed.icon), drawn with the app's Lucide set. */
const ICONS: Record<IconName, LucideIcon> = {
  reply: MessageCircleIcon,
  "reply-arrow": ReplyIcon,
  repost: Repeat2Icon,
  heart: HeartIcon,
  bookmark: BookmarkIcon,
  upvote: ArrowBigUpIcon,
  "thumbs-up": ThumbsUpIcon,
  star: StarIcon,
  eye: EyeIcon,
  "eye-off": EyeOffIcon,
  users: UsersIcon,
  thread: MessagesSquareIcon,
  download: DownloadIcon,
  fork: GitForkIcon,
  "git-pull": GitPullRequestIcon,
  "git-merge": GitMergeIcon,
  "git-draft": GitPullRequestDraftIcon,
  "git-closed": GitPullRequestClosedIcon,
  "issue-open": CircleDotIcon,
  "issue-closed": CircleCheckIcon,
  commit: GitCommitHorizontalIcon,
  license: ScaleIcon,
  tag: TagIcon,
  package: PackageIcon,
  code: CodeIcon,
  play: PlayIcon,
  music: MusicIcon,
  list: ListIcon,
  clock: ClockIcon,
  calendar: CalendarIcon,
  book: BookIcon,
  file: FileIcon,
  link: LinkIcon,
  "external-link": ExternalLinkIcon,
  globe: GlobeIcon,
  check: CheckIcon,
  "check-circle": CircleCheckIcon,
  refresh: RefreshCwIcon,
  pin: MapPinIcon,
  phone: PhoneIcon,
  navigate: NavigationIcon,
  copy: CopyIcon,
  camera: CameraIcon,
  quote: QuoteIcon,
  award: AwardIcon,
};

// For a feed whose plugin names no icon: the lists platforms commonly have, by their ids.
const FEED_ICONS: Record<string, LucideIcon> = {
  bookmarks: BookmarkIcon,
  Bookmarks: BookmarkIcon,
  saved: BookmarkIcon,
  likes: HeartIcon,
  favorites: StarIcon,
  favourites: StarIcon,
  reposts: Repeat2Icon,
  upvoted: ArrowBigUpIcon,
  WL: ClockIcon,
  LL: ThumbsUpIcon,
};
const feedIcon = (f: Feed) => (f.icon && ICONS[f.icon]) || FEED_ICONS[f.id] || ListIcon;

/** One platform: what its account is doing, what it saves, its media rules and its accounts. */
export function Platform({ plugin, accounts: own, all, plugins, waiting, update, signIn, apply }: Props) {
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [global, setGlobal] = useState<MediaPolicy>();
  useEffect(() => void api("GET /api/media/policy").then(setGlobal), []);
  const a = own.find((x) => x.id === selected) ?? own[0];
  const connect = (profile?: string) => api("POST /api/accounts", { body: { plugin: plugin.id, profile } }).then(signIn);
  const nameOf = (x: Account) => (x.capture && !x.identity && !x.label ? "Unidentified browser" : accountName(x, plugins.find((p) => p.id === x.plugin)?.name ?? x.plugin));

  // A plugin reading this Mac has no sign-in: Connect makes its one account.
  const local = !plugin.loginUrl && !!plugin.canSync;
  const connectable = !!plugin.loginUrl || (local && plugin.available);
  const connectButton = (props?: ComponentProps<typeof Button>) => local ? (
    <Button {...props} leadingIcon={PlusIcon} onClick={() => connect()}>
      Connect
    </Button>
  ) : (
    <SignInMenu plugin={plugin.id} accounts={all} plugins={plugins} onPick={connect}>
      <Button {...props} leadingIcon={LogInIcon}>Connect</Button>
    </SignInMenu>
  );
  // The extension is set up in its own settings; the app can only point there.
  const extension = plugin.canCapture && (
    <Section title="Browser extension" action={<Badge size="compact" color="accent">Recommended</Badge>}>
      <SettingRow
        icon={<PuzzleIcon />}
        label={
          <span className="block whitespace-normal py-1.5">
            Backs up what you save on {plugin.name} as you browse, in the browser you are already signed in to. In the Bookmarkio extension’s settings, turn on {plugin.name} under “Back up what you save as you browse”. Paired browsers are listed under Devices.
            {!!plugin.captureFeeds?.length && (
              <span className="mt-1.5 flex flex-wrap gap-1">
                {plugin.captureFeeds.map((f) => {
                  const Icon = feedIcon(f);
                  return <Chip key={f.id}><Icon />{f.name}</Chip>;
                })}
              </span>
            )}
          </span>
        }
      />
    </Section>
  );
  // The plugin list reloads on window focus, which brings the saved values back.
  const settings = !!plugin.settings?.length && (
    <Section title="Settings">
      <Fields fields={plugin.settings} values={plugin.values ?? {}} onChange={(body) => api("PUT /api/plugins/:id/settings", { id: plugin.id, body }).then(() => dispatchEvent(new Event("focus")))} />
    </Section>
  );

  if (!a)
    return settings || plugin.canImport || extension ? (
      <Pane icon={<PlatformIcon plugin={plugin} />} title={plugin.name} actions={!extension && connectable && connectButton()}>
        {extension}
        {extension && plugin.canSync && connectable && (
          <Section title="Background sync">
            <SettingRow icon={<RefreshCwIcon />} label={local ? "Read from this Mac about once a day" : `Sign in to ${plugin.name} here; it checks about once a day`}>
              {connectButton({ size: "compact", variant: "tertiary" })}
            </SettingRow>
          </Section>
        )}
        {plugin.canImport && (
          <Section title="Import">
            <ImportFile source={{ plugin: plugin.id }} />
          </Section>
        )}
        {settings}
      </Pane>
    ) : (
      <Empty>
        <EmptyMedia variant="icon">
          <PlatformIcon plugin={plugin} />
        </EmptyMedia>
        <EmptyTitle>{plugin.name}</EmptyTitle>
        {connectable ? (
          <EmptyContent>{connectButton()}</EmptyContent>
        ) : (
          <EmptyDescription>{local ? "Not found on this Mac" : "Links you add are saved here."}</EmptyDescription>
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
        <Card className="min-h-0 divide-y overflow-hidden rounded-xl border pb-0">
          {own.map((x) => {
            const name = nameOf(x);
            const shared = all.filter((y) => y.profile === x.profile && y.id !== x.id);
            const status = STATUS[x.status];
            return (
              <div key={x.id} onClick={() => setSelected(x.id)} className={cn("flex min-h-12 items-center gap-3 ps-4 pe-2 text-sm", own.length > 1 && x.id === a.id && "bg-active")}>
                {x.identity?.avatar ? (
                  <img src={x.identity.avatar} alt="" className="-mx-1 size-6 shrink-0 rounded-full bg-muted" />
                ) : (
                  <span className="-mx-1 grid size-6 shrink-0 place-items-center">
                    <PlatformIcon plugin={plugin} />
                  </span>
                )}
                {editing === x.id ? (
                  <Input
                    size="compact"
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
                    {x.capture && (
                      <Cue label="Saved by the browser extension">
                        <PuzzleIcon className="size-4 text-muted-foreground" />
                      </Cue>
                    )}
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
                  <Button variant="tertiary" size="compact" leadingIcon={LogInIcon} loading={waiting.includes(x.id)} onClick={() => api("POST /api/accounts/:id/signin", { id: x.id }).then(() => signIn(x))}>
                    Sign in again
                  </Button>
                ) : x.lastSyncedAt && (
                  <span className="text-xs text-muted-foreground" title={new Date(x.lastSyncedAt).toLocaleString()}>Synced {ago(x.lastSyncedAt)}</span>
                )}
                {remove(x, name)}
              </div>
            );
          })}
        </Card>
        {plugin.canSync && plugin.loginUrl && (
          <SignInMenu plugin={plugin.id} accounts={all} plugins={plugins} onPick={connect}>
            <Button variant="ghost" size="compact" className="justify-self-start text-muted-foreground" leadingIcon={PlusIcon}>
              Add account
            </Button>
          </SignInMenu>
        )}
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

      {extension}

      {!a.capture && plugin.canSync && <Section title="Background sync">
        {plugin.loginUrl && (
          <SwitchRow label="Show browser during previews and sync" checked={!!a.showBrowser} onToggle={() => update(id, { showBrowser: !a.showBrowser })} />
        )}
        <SettingRow label="Auto-sync">
          <Tooltip content="Check for new posts about once a day. Turn off to sync manually. Saved posts remain available.">
            <Switch size="compact" className="p-0 [&>span:last-child]:sr-only" label={`Auto-sync ${nameOf(a)}`} checked={a.enabled} onToggle={() => update(id, { enabled: !a.enabled })} />
          </Tooltip>
        </SettingRow>
        <SettingRow
          icon={a.status === "syncing" && <Spinner aria-hidden="true" />}
          label={a.status === "syncing" ? (a.progress?.feed ? `Syncing ${a.progress.feed}` : "Syncing") : "Manual sync"}
        >
          {a.status === "syncing" ? (
            <Button size="compact" variant="tertiary" onClick={() => api("POST /api/accounts/:id/cancel", { id })}>Stop sync</Button>
          ) : (
            <div className="flex items-stretch">
              <Button size="compact" variant="tertiary" className="rounded-e-none" leadingIcon={RefreshCwIcon} disabled={!!STATUS[a.status]} onClick={() => api("POST /api/accounts/:id/sync", { id })}>Sync now</Button>
              <DropdownMenu>
                <DropdownTrigger render={<Button size="icon-compact" variant="tertiary" className="-ms-px rounded-s-none" aria-label="More sync options" disabled={!!STATUS[a.status]}><ChevronDownIcon /></Button>} />
                <DropdownContent className="max-h-72 overflow-y-auto">
                  <MenuItem index={0} label="Resync all history" onSelect={() => api("POST /api/accounts/:id/sync", { id, query: { mode: "complete" } })} />
                  {!!a.feeds?.some(f => !a.feedsOff?.includes(f.id)) && <DropdownLabel>Resync one feed’s history</DropdownLabel>}
                  {a.feeds?.filter(f => !a.feedsOff?.includes(f.id)).map((f, i) => (
                    <MenuItem key={f.id} index={i + 1} label={f.name} onSelect={() => api("POST /api/accounts/:id/sync", { id, query: { mode: "complete", feed: f.id } })} />
                  ))}
                </DropdownContent>
              </DropdownMenu>
            </div>
          )}
        </SettingRow>
      </Section>}

      <Section title="What to save">
        {a.feeds?.length ? (
          a.feeds.map((f) => {
            const Icon = feedIcon(f);
            return (
              <SwitchRow key={f.id} icon={<Icon />} label={f.name} checked={!a.feedsOff?.includes(f.id)} onToggle={() => toggleFeed(f.id, !!a.feedsOff?.includes(f.id))} />
            );
          })
        ) : (
          <p className="px-4 py-3.5 text-muted-foreground text-sm">Lists appear after the first sync.</p>
        )}
        {plugin.full && !a.capture && (
          <SwitchRow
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
            checked={!!a.full}
            onToggle={() => update(id, { full: !a.full })}
          />
        )}
      </Section>

      {plugin.canImport && (
        <Section title="Import">
          <ImportFile source={{ account: id }} />
        </Section>
      )}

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

/** The plugin's own file format, uploaded and filed under the account, or under the plugin when it has none. */
function ImportFile({ source }: { source: ImportSource }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = (file: File) => {
    setBusy(true);
    void importBookmarks(file, source).finally(() => setBusy(false));
  };
  return (
    <SettingRow icon={<UploadIcon />} label="Bookmarks file">
      <input ref={input} type="file" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so choosing the same file again still fires
          if (file) void upload(file);
        }}
      />
      <Button variant="tertiary" size="compact" loading={busy} onClick={() => input.current?.click()}>
        Choose file
      </Button>
    </SettingRow>
  );
}

type ImportSource = { account: string } | { plugin: string };

/** Uploads a bookmarks file: a browser's export, or the account or plugin's own format. No source: Links. */
export async function uploadBookmarks(file: File, source?: ImportSource): Promise<Api["POST /api/import"]["out"]> {
  const body = new FormData();
  body.set("file", file);
  for (const [key, value] of Object.entries(source ?? {})) body.set(key, value);
  const res = await fetch("/api/import", { method: "POST", body });
  const out = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(out.error);
  return out;
}

/** uploadBookmarks, then a toast of what it added. */
export const importBookmarks = (file: File, source?: ImportSource) =>
  uploadBookmarks(file, source).then(
    (out) => void toastManager.add({ title: `${out.added.toLocaleString()} added`, description: out.existing ? `${out.existing.toLocaleString()} already saved` : undefined }),
    (e) => void toastManager.add({ type: "error", title: (e as Error).message }),
  );

const Chip = ({ className, children }: { className?: string; children: ReactNode }) => (
  <span className={cn("inline-flex h-5 items-center gap-1 rounded-md bg-muted px-1.5 text-foreground/80 text-xs [&>svg]:size-3", className)}>{children}</span>
);

/** An icon whose meaning is its tooltip. */
const Cue = ({ label, children }: { label: string; children: ReactElement }) => (
  <Tooltip content={label}>
    <span role="img" aria-label={label} className="flex shrink-0">
      {children}
    </span>
  </Tooltip>
);

/**
 * Picks where a new account of the plugin signs in: an existing sign-in (so a shared login like Google is one click) or a new one.
 * Sign-ins are the browser profiles of other platforms' accounts, the most recently synced first; with none, the button picks a new one.
 */
export function SignInMenu({ plugin, accounts, plugins, onPick, children }: { plugin: string; accounts: Account[]; plugins: Plugin[]; onPick(profile?: string): void; children: ReactElement<{ onClick?(): void }> }) {
  const platform = (id: string) => plugins.find((p) => p.id === id) ?? { id, name: id };
  const latest = (on: Account[]) => on.map((a) => a.lastSyncedAt ?? "").sort().at(-1)!;
  // Capture-only accounts have no browser profile to sign in with.
  const signIns = [...Map.groupBy(accounts.filter((a) => !a.capture), (a) => a.profile)]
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
      {/* The label span is inline; a flex row keeps the icon beside the text. */}
      <span className="flex items-center gap-1.5">
        <SwapIcon from={CopyIcon} to={CheckIcon} copied={copied} />
        {copied ? "Copied" : children}
      </span>
    </Button>
  );
}

export function fixPrompt(a: Account) {
  return `My Bookmarkio account "${a.id}" (plugin "${a.plugin}") is paused because its sync failed:

${a.lastError ?? "(no error recorded)"}

Repair the plugin using the bookmarkio MCP server at ${location.origin}/mcp (it needs an admin key from Settings > AI connections). Follow this loop:
1. inspect({ accountId: "${a.id}" }): get the error, sync log, pluginFile path on disk, and lastFailure (DOM, screenshot, console errors, raw HTML, and captured responses from the failed run).
2. Read the files in lastFailure first; only call browser_probe if lastFailure is missing or you need to load another URL, scroll, or run a read-only JS probe script.
3. Edit pluginFile directly on disk to match what the platform sends now.
4. test_plugin({ accountId: "${a.id}" }): dry-run it. If it errors or the items look wrong, go back to step 2.
5. manage_account({ action: "resume", accountId: "${a.id}" }): only once test_plugin returns correct items.`;
}
