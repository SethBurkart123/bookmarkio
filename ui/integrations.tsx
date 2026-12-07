import { ChevronLeftIcon, CirclePauseIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { Account, Api, AppEvent } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, MediaControls, PageHeader } from "./controls.tsx";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type Plugin = { id: string; name: string; loginUrl?: string };
type Props = { accounts: Account[]; plugins: Plugin[]; apply(e: AppEvent): void };
type Update = (id: string, body: Api["PATCH /api/accounts/:id"]["in"]) => void;

export function Integrations({ accounts, plugins: initial, apply }: Props) {
  const [plugins, setPlugins] = useState(initial);
  const [selected, setSelected] = useState<string>(); // unset on a narrow window shows the list
  const [waiting, setWaiting] = useState<string[]>([]); // accounts whose sign-in window this page opened

  // There is no event for a plugin an agent just wrote, so the list reloads when the window regains focus.
  useEffect(() => {
    const reload = () => api("GET /api/plugins").then(setPlugins);
    reload();
    addEventListener("focus", reload);
    return () => removeEventListener("focus", reload);
  }, []);
  useEffect(() => setWaiting((ids) => ids.filter((id) => accounts.some((a) => a.id === id && a.status === "needs_auth"))), [accounts]);

  // Accounts whose plugin file is gone still get a row, so they can be removed.
  const byId = new Map(plugins.map((p) => [p.id, p]));
  for (const a of accounts) if (!byId.has(a.plugin)) byId.set(a.plugin, { id: a.plugin, name: a.plugin });
  const list = [...byId.values()];
  const current = byId.get(selected ?? "") ?? list[0];

  const update: Update = (id, body) => api("PATCH /api/accounts/:id", { id, body }).then((account) => apply({ type: "account", account }));
  const signIn = (account: Account) => {
    setWaiting((ids) => [...ids, account.id]);
    apply({ type: "account", account });
  };

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <PageHeader>
        <h1 className="font-semibold">Integrations</h1>
        <AddPlatform />
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <ul className={cn("w-72 shrink-0 overflow-y-auto overscroll-contain border-e [scrollbar-gutter:stable] @max-2xl:w-full", selected && "@max-2xl:hidden")}>
          {list.map((p) => {
            const own = accounts.filter((a) => a.plugin === p.id);
            const on = own.some((a) => a.enabled);
            return (
              <li key={p.id} className={cn("flex h-12 items-center gap-3 border-b pe-4 hover:bg-accent", p === current && "@2xl:bg-accent")}>
                <button
                  type="button"
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center gap-3 ps-4 text-start font-medium text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    !on && "opacity-50",
                  )}
                  aria-current={p === current ? "true" : undefined}
                  onClick={() => setSelected(p.id)}
                >
                  {cue(own, waiting) ?? <SiteIcon plugin={p} />}
                  <span className="truncate">{p.name}</span>
                </button>
                {own.length > 0 && (
                  <Switch checked={on} aria-label={`Sync ${p.name}`} onCheckedChange={(enabled) => own.forEach((a) => a.enabled !== enabled && update(a.id, { enabled }))} />
                )}
              </li>
            );
          })}
        </ul>
        {current && (
          <section className={cn("min-w-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]", !selected && "@max-2xl:hidden")}>
            <Pane plugin={current} accounts={accounts.filter((a) => a.plugin === current.id)} waiting={waiting} update={update} signIn={signIn} apply={apply} back={() => setSelected(undefined)} />
          </section>
        )}
      </div>
    </div>
  );
}

/** What a plugin's row shows in place of its icon: its worst problem, else that it is busy, else nothing. */
function cue(own: Account[], waiting: string[]): ReactNode {
  const busy = (a: Account) => a.status === "syncing" || waiting.includes(a.id);
  if (own.some((a) => a.status === "paused")) return <CirclePauseIcon role="img" aria-label="Paused" className="size-5 shrink-0 text-destructive" />;
  if (own.some((a) => !busy(a) && (a.status === "needs_auth" || a.lastError)))
    return <TriangleAlertIcon role="img" aria-label="Needs attention" className="size-5 shrink-0 text-warning" />;
  if (own.some(busy)) return <Spinner className="size-5 shrink-0 text-muted-foreground" />;
}

type PaneProps = { plugin: Plugin; accounts: Account[]; waiting: string[]; update: Update; signIn(a: Account): void; apply(e: AppEvent): void; back(): void };

function Pane({ plugin, accounts: own, waiting, update, signIn, apply, back }: PaneProps) {
  const connect = () => api("POST /api/accounts", { body: { plugin: plugin.id } }).then(signIn);
  const remove = (a: Account) => (
    <Confirm
      label="Remove"
      question={`Remove ${a.id}?`}
      description={`Deletes its posts with their tags and notes, and its saved media. Nothing changes on ${plugin.name}.`}
      onConfirm={() => api("DELETE /api/accounts/:id", { id: a.id }).then(() => apply({ type: "account.deleted", id: a.id }))}
    />
  );
  return (
    <div className="grid max-w-2xl px-6 pt-2 pb-12">
      <Button variant="ghost" size="sm" className="-ms-2 justify-self-start @2xl:hidden" onClick={back}>
        <ChevronLeftIcon />
        {plugin.name}
      </Button>
      {own.map((a) => (
        <div key={a.id} className="grid gap-4 border-b py-5">
          {own.length > 1 && (
            <div className="flex items-center gap-3">
              <Label className={cn("me-auto gap-3", !a.enabled && "text-muted-foreground")}>
                {a.id}
                <Switch checked={a.enabled} onCheckedChange={(enabled) => update(a.id, { enabled })} />
              </Label>
              {remove(a)}
            </div>
          )}
          <Status account={a} waiting={waiting.includes(a.id)} signIn={signIn} />
          {!!a.feeds?.length && (
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              {a.feeds.map((f) => (
                <Label key={f.id} className="font-normal">
                  {f.name}
                  <Switch
                    checked={!a.feedsOff?.includes(f.id)}
                    onCheckedChange={(on) => update(a.id, { feedsOff: on ? a.feedsOff?.filter((x) => x !== f.id) : [...(a.feedsOff ?? []), f.id] })}
                  />
                </Label>
              ))}
            </div>
          )}
          <Label className="font-normal">
            Custom media settings
            <Switch checked={!!a.media} onCheckedChange={(custom) => (custom ? api("GET /api/media/policy").then((media) => update(a.id, { media })) : update(a.id, { media: null }))} />
          </Label>
          {a.media && <MediaControls policy={a.media} onChange={(media) => update(a.id, { media })} />}
        </div>
      ))}
      <div className="flex gap-2 pt-4">
        {own.length === 1 && remove(own[0]!)}
        <Button size="sm" variant={own.length ? "ghost" : "default"} className={cn(own.length && "text-muted-foreground")} onClick={connect}>
          {own.length ? "Add account" : "Connect"}
        </Button>
      </div>
    </div>
  );
}

/** The one thing an account's state asks for: sign in, a fix, or nothing but the time of its last sync. */
function Status({ account: a, waiting, signIn }: { account: Account; waiting: boolean; signIn(a: Account): void }) {
  const id = a.id;
  const [error, ...trace] = a.lastError?.split("\n") ?? [];
  return (
    <div className="grid gap-3">
      {error && (
        <details className={cn("text-xs", a.status === "paused" ? "text-destructive-foreground" : "text-warning-foreground")}>
          <summary className="cursor-default select-none">{error}</summary>
          {trace.length > 0 && (
            <pre className="mt-2 max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap rounded-lg bg-muted p-3 font-mono text-muted-foreground [overflow-wrap:anywhere]">{trace.join("\n")}</pre>
          )}
        </details>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {a.status === "needs_auth" ? (
          <Button size="sm" loading={waiting} onClick={() => api("POST /api/accounts/:id/signin", { id }).then(() => signIn(a))}>
            Sign in
          </Button>
        ) : a.status === "paused" ? (
          <>
            <CopyButton size="sm" text={() => fixPrompt(a)}>
              Copy fix prompt
            </CopyButton>
            <Button size="sm" variant="outline" onClick={() => api("POST /api/accounts/:id/resume", { id })}>
              Resume
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" loading={a.status === "syncing"} onClick={() => api("POST /api/accounts/:id/sync", { id })}>
              Sync now
            </Button>
            {a.lastSyncedAt && <span className="text-muted-foreground text-xs tabular-nums">{ago(a.lastSyncedAt)}</span>}
          </>
        )}
      </div>
    </div>
  );
}

/** The favicon of the site the plugin signs in to, with its initial behind it for when that fails to load. */
function SiteIcon({ plugin }: { plugin: Plugin }) {
  // A login page on another host (YouTube's is accounts.google.com) names the site it returns to in a query value.
  const url = plugin.loginUrl && new URL(plugin.loginUrl);
  const site = url && new URL([...url.searchParams.values()].find((v) => /^https?:\/\//.test(v)) ?? url).origin;
  return (
    <span className="relative grid size-5 shrink-0 place-items-center rounded bg-muted font-medium text-[11px] text-muted-foreground uppercase">
      {plugin.name[0]}
      {site && <img src={`${site}/favicon.ico`} alt="" className="absolute inset-0 size-5 rounded" onError={(e) => e.currentTarget.remove()} />}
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
      {copied ? "Copied" : children}
    </Button>
  );
}

function AddPlatform() {
  const [site, setSite] = useState("");
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Add a platform" title="Add a platform" />}>
        <PlusIcon />
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Add a platform</DialogTitle>
          <DialogDescription>Paste this into your coding agent.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-3">
          <Input placeholder="youtube.com" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Site" />
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere]">{platformPrompt(site.trim() || "…")}</pre>
          <CopyButton className="justify-self-end" disabled={!site.trim()} text={() => platformPrompt(site.trim())}>
            Copy
          </CopyButton>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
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
