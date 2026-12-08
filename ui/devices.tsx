import { ExternalLinkIcon, GlobeIcon, LinkIcon, MonitorSmartphoneIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type HTMLAttributes, type ReactElement } from "react";
import type { CollectionShare, DeviceSyncState } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, Pane, Section, SettingRow } from "./controls.tsx";
import { collectionIcon } from "./filters.tsx";
import { CopyButton, type Plugin } from "./integrations.tsx";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/fluid/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/fluid/context-menu";
import { Input } from "@/components/fluid/input";
import { MenuItem } from "@/components/fluid/menu-item";
import { toastManager } from "@/components/ui/toast";

const fail = (e: Error) => void toastManager.add({ type: "error", title: e.message });

/** Sign in to a sync server, then sync and manage the collections shared as public links. */
export function Devices({ plugins }: { plugins: Plugin[] }) {
  const [sync, setSync] = useState<DeviceSyncState>();
  const [loadError, setLoadError] = useState<string>();
  const [shares, setShares] = useState<CollectionShare[]>([]);
  const load = () => api("GET /api/device-sync").then(state => { setLoadError(undefined); setSync(state); }, (e: Error) => setLoadError(e.message));
  const loadShares = () => api("GET /api/device-sync/shares").then(setShares, fail);
  useEffect(() => void load(), []);
  useEffect(() => {
    let current = true;
    setShares([]);
    if (sync?.remote) void api("GET /api/device-sync/shares").then(rows => { if (current) setShares(rows); }, fail);
    return () => { current = false; };
  }, [sync?.remote, sync?.email]);
  // Background runs can start while the pane is open.
  useEffect(() => {
    if (!sync?.remote) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [sync?.remote]);

  if (!sync || loadError) return (
    <Pane icon={<MonitorSmartphoneIcon />} title="Devices">
      {loadError ? <><Alert variant="error"><AlertTitle>{loadError}</AlertTitle></Alert><Button size="compact" onClick={load}>Retry</Button></> : <span role="status">Loading…</span>}
    </Pane>
  );
  if (sync.status === "disconnected") return <SignIn onDone={load} />;
  const syncNow = async () => {
    setSync({ ...sync, status: "syncing" });
    try { await api("POST /api/device-sync/sync"); }
    catch (error) { fail(error as Error); }
    await load();
  };
  const nameOf = (id: string) => plugins.find((p) => p.id === id)?.name ?? id;
  const { remote } = sync;
  return (
    <Pane
      icon={<MonitorSmartphoneIcon />}
      title="Devices"
      meta={<span className="truncate text-muted-foreground text-sm">{sync.email} on {sync.remote && new URL(sync.remote).host}</span>}
      actions={
        <>
          <Button size="compact" variant="ghost" onClick={() => api("POST /api/device-sync/disconnect").then(load, fail)}>Sign out</Button>
          <Button size="compact" variant="tertiary" leadingIcon={RefreshCwIcon} loading={sync.status === "syncing"} onClick={syncNow}>Sync now</Button>
        </>
      }
    >
      {sync.status === "error" ? (
        <Alert variant="error">
          <TriangleAlertIcon />
          <AlertTitle>{sync.error}</AlertTitle>
        </Alert>
      ) : (
        <span className="-mt-6 ps-1 text-muted-foreground text-sm">{sync.lastSync ? `Synced ${ago(new Date(sync.lastSync).toISOString())}` : "Not synced yet"}</span>
      )}
      {remote && (
        <Section title="Web">
          <SettingRow icon={<GlobeIcon />} label="Web and mobile app">
            <CopyButton size="compact" variant="ghost" text={() => remote}>Copy link</CopyButton>
            <Button size="compact" variant="ghost" leadingIcon={ExternalLinkIcon} render={<a href={remote} target="_blank" rel="noreferrer" />}>Open</Button>
          </SettingRow>
        </Section>
      )}
      {shares.length > 0 && (
        <Section title="Shared">
          {shares.map((s) => {
            const Icon = collectionIcon(s.collection);
            return (
              <SettingRow key={s.id} icon={<Icon />} label={<>{s.collection} <span className="text-muted-foreground">{nameOf(s.plugin)}</span></>}>
                <CopyButton size="compact" variant="ghost" text={() => s.url}>Copy link</CopyButton>
                <Confirm label={`Stop sharing ${s.collection}`} question={`Stop sharing ${s.collection}?`} description="Its link stops working now." onConfirm={() => api("DELETE /api/device-sync/shares/:id", { id: s.id }).then(loadShares, fail)} />
              </SettingRow>
            );
          })}
        </Section>
      )}
    </Pane>
  );
}

function SignIn({ onDone }: { onDone(): void }) {
  const [busy, setBusy] = useState<"in" | "up">();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const register = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "up";
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name)).trim();
    setBusy(register ? "up" : "in");
    api("POST /api/device-sync/connect", { body: { remote: field("remote"), email: field("email"), password: String(form.get("password")), register } })
      .then(onDone, fail)
      .finally(() => setBusy(undefined));
  };
  return (
    <Pane icon={<MonitorSmartphoneIcon />} title="Devices">
      <form className="grid gap-3" onSubmit={submit}>
        <p className="text-sm text-muted-foreground">Signing in merges this library with the one on your sync server.</p>
        <Input name="remote" type="url" required aria-label="Server" placeholder="https://sync.example.com" autoFocus />
        <Input name="email" type="email" required aria-label="Email" placeholder="Email" autoComplete="username" />
        <Input name="password" type="password" required aria-label="Password" placeholder="Password" autoComplete="current-password" />
        <div className="flex justify-end gap-2">
          <Button type="submit" value="up" size="compact" variant="ghost" loading={busy === "up"} disabled={!!busy}>Create account</Button>
          <Button type="submit" value="in" size="compact" loading={busy === "in"} disabled={!!busy}>Sign in</Button>
        </div>
      </form>
    </Pane>
  );
}

/** Right-click a collection to copy its public link, shared on first use. */
export function ShareMenu({ plugin, collection, children }: { plugin: string; collection: string; children: ReactElement<HTMLAttributes<HTMLElement>> }) {
  const share = async () => {
    const shared = (await api("GET /api/device-sync/shares")).find((s) => s.plugin === plugin && s.collection === collection);
    const { url } = shared ?? (await api("POST /api/device-sync/shares", { body: { plugin, collection } }));
    await navigator.clipboard.writeText(url);
    toastManager.add({ title: "Link copied" });
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>
        <MenuItem index={0} icon={LinkIcon} label="Copy public link" onSelect={() => void share().catch(fail)} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
