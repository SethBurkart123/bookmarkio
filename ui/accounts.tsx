import { CheckIcon, CopyIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import type { Account, AccountStatus, AppEvent, MediaPolicy } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, MediaControls, PageHeader } from "./controls.tsx";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardPanel, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

const STATUS: Record<AccountStatus, [string, BadgeProps["variant"]]> = {
  idle: ["Ready", "success"],
  syncing: ["Syncing", "info"],
  paused: ["Paused", "error"],
  needs_auth: ["Signed out", "warning"],
};

type Props = { accounts: Account[]; plugins: { id: string; name: string }[]; apply(e: AppEvent): void };

export function Accounts({ accounts, plugins, apply }: Props) {
  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  return (
    <>
      <PageHeader>
        <h1 className="font-semibold">Accounts</h1>
        <div className="ms-auto flex flex-wrap justify-end gap-2">
          {plugins.map((p) => (
            <Button
              key={p.id}
              variant="outline"
              size="sm"
              onClick={() => api("POST /api/accounts", { body: { plugin: p.id } }).then((account) => apply({ type: "account", account }))}
            >
              <PlusIcon /> Connect {p.name}
            </Button>
          ))}
        </div>
      </PageHeader>
      <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6">
        {accounts.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UsersIcon />
              </EmptyMedia>
              <EmptyTitle>No accounts yet</EmptyTitle>
              <EmptyDescription>Connecting opens a browser window where you sign in once.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          accounts.map((a) => <AccountRow key={a.id} account={a} name={names[a.plugin] ?? a.plugin} apply={apply} />)
        )}
      </div>
    </>
  );
}

function AccountRow({ account: a, name, apply }: { account: Account; name: string; apply(e: AppEvent): void }) {
  const [copied, setCopied] = useState(false);
  const id = a.id;
  const [status, variant] = STATUS[a.status];
  const setMedia = (media: MediaPolicy | null) => api("PATCH /api/accounts/:id", { id, body: { media } }).then((account) => apply({ type: "account", account }));
  const copyPrompt = () => navigator.clipboard.writeText(fixPrompt(a)).then(() => setCopied(true));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{name}</CardTitle>
        <CardDescription>
          {id} · {a.lastSyncedAt ? `last synced ${ago(a.lastSyncedAt)}` : "never synced"}
        </CardDescription>
        <CardAction>
          <Badge variant={variant} size="lg">
            {a.status === "syncing" && <Spinner />}
            {status}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardPanel className="grid gap-4">
        {a.status === "needs_auth" && (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => api("POST /api/accounts/:id/signin", { id })}>Sign in</Button>
            <span className="text-muted-foreground text-sm">A browser window opens. Log in, then close it.</span>
          </div>
        )}
        {a.status === "idle" && (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => api("POST /api/accounts/:id/sync", { id })}>Sync now</Button>
            {a.lastError && <span className="text-muted-foreground text-sm">{a.lastError}</span>}
          </div>
        )}
        {a.status === "paused" && (
          <>
            <Alert variant="error" className="block">
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{a.lastError ?? "Sync failed."}</pre>
            </Alert>
            <div className="flex flex-wrap gap-2">
              <Button onClick={copyPrompt}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copied ? "Copied" : "Copy fix prompt"}
              </Button>
              <Button variant="outline" onClick={() => api("POST /api/accounts/:id/resume", { id })}>
                Resume
              </Button>
            </div>
          </>
        )}
        <div className="grid gap-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <Label className="font-normal">
              <Switch checked={!a.media} onCheckedChange={(global) => (global ? setMedia(null) : api("GET /api/media/policy").then(setMedia))} />
              Use global media settings
            </Label>
            <Confirm
              label="Remove"
              question="Delete its browser profile, bookmarks and media?"
              onConfirm={() => api("DELETE /api/accounts/:id", { id }).then(() => apply({ type: "account.deleted", id }))}
            />
          </div>
          {a.media && <MediaControls policy={a.media} onChange={setMedia} />}
        </div>
      </CardPanel>
    </Card>
  );
}

function fixPrompt(a: Account) {
  return `My bookmarkest account "${a.id}" (plugin "${a.plugin}") is paused because its sync failed:

${a.lastError ?? "(no error recorded)"}

Repair the plugin using the bookmarkest MCP server at ${location.origin}/mcp. Follow this loop:
1. inspect_account "${a.id}": read the error, the last sync log and the plugin source.
2. capture: load the relevant page in the account's signed-in browser and look at its DOM, screenshot and JSON responses.
3. write_plugin: rewrite the plugin to match what the platform sends now.
4. test_sync "${a.id}": dry-run it. If it errors or the items look wrong, go back to step 2.
5. resume_account "${a.id}": only once test_sync returns correct items.`;
}
