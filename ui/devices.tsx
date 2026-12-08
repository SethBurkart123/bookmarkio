import { CreditCardIcon, ExternalLinkIcon, FileTextIcon, GlobeIcon, HardDriveIcon, KeyRoundIcon, LibraryIcon, Link2Icon, MonitorSmartphoneIcon, RefreshCwIcon, TriangleAlertIcon, UserXIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import type { CollectionShare, DeviceSyncState, SyncAccount } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { useCollections } from "./collections.tsx";
import { Confirm, Pane, Section, SettingRow } from "./controls.tsx";
import { collectionIcon } from "./filters.tsx";
import { CopyButton, type Plugin } from "./integrations.tsx";
import { pageTitle, usePages } from "./notes/pages.ts";
import { ShareDialog, targetOf, type ShareRequest } from "./share.tsx";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/fluid/dialog";
import { Input } from "@/components/fluid/input";
import { toastManager } from "@/components/ui/toast";

const fail = (e: Error) => void toastManager.add({ type: "error", title: e.message });

/** Sign in to a sync server, then sync and manage what is shared as public links. */
export function Devices({ plugins }: { plugins: Plugin[] }) {
  const [sync, setSync] = useState<DeviceSyncState>();
  const [loadError, setLoadError] = useState<string>();
  const [shares, setShares] = useState<CollectionShare[]>([]);
  const [sharing, setSharing] = useState<ShareRequest>();
  const collections = useCollections();
  const pages = usePages() ?? [];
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
            const [name, detail, Icon] =
              s.kind === "source" ? [s.collection, nameOf(s.plugin), collectionIcon(s.collection)]
              : s.kind === "custom" ? [collections.find((c) => c.id === s.targetId)?.name ?? "Collection", "Collection", LibraryIcon]
              : [pageTitle(pages.find((p) => p.id === s.targetId) ?? { title: "" }), "Page", FileTextIcon];
            return (
              <SettingRow key={s.id} icon={<Icon />} label={<>{s.title || name} <span className="text-muted-foreground">{detail}</span></>}>
                <CopyButton size="compact" variant="ghost" text={() => s.url}>Copy link</CopyButton>
                <Button size="compact" variant="ghost" onClick={() => setSharing({ target: targetOf(s), name })}>Edit</Button>
                <Confirm label={`Stop sharing ${name}`} question={`Stop sharing ${name}?`} description="Its link stops working now." onConfirm={() => api("DELETE /api/device-sync/shares/:id", { id: s.id }).then(loadShares, fail)} />
              </SettingRow>
            );
          })}
        </Section>
      )}
      <Account key={`${sync.remote} ${sync.email}`} onDeleted={load} />
      <ShareDialog request={sharing} onClose={() => (setSharing(undefined), void loadShares())} />
    </Pane>
  );
}

const PLANS = { free: "Free", pro: "Pro", pro_plus: "Pro+" };
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`);
const usage = (used: string | number, limit: string | number | null) => (limit === null ? `${used}` : `${used} of ${limit}`);

/** Plan, usage and account controls; hidden on a server too old to report them. */
function Account({ onDeleted }: { onDeleted(): void }) {
  const [account, setAccount] = useState<SyncAccount>();
  const [dialog, setDialog] = useState<"password" | "delete">();
  const [billing, setBilling] = useState(false);
  useEffect(() => void api("GET /api/device-sync/account").then(setAccount, () => {}), []);
  if (!account) return null;
  const paid = account.plan !== "free";
  const openBilling = () => {
    setBilling(true);
    api("POST /api/device-sync/billing/:id", { id: paid ? "portal" : "checkout" })
      .then(({ url }) => void window.open(url, "_blank"), fail)
      .finally(() => setBilling(false));
  };
  const trial = account.trialEndsAt && account.trialEndsAt > Date.now() ? new Date(account.trialEndsAt).toLocaleDateString() : null;
  const canBill = paid ? account.portalEnabled : account.checkoutEnabled;
  const full = account.storageLimitBytes !== null && account.storageBytes >= account.storageLimitBytes;
  return (
    <>
      <Section title={account.billingEnabled ? "Plan" : "Usage"}>
        {account.billingEnabled && (
          <SettingRow icon={<CreditCardIcon />} label={<>{PLANS[account.plan]} {trial && <span className="text-muted-foreground">Trial until {trial}</span>}</>}>
            {canBill && <Button size="compact" variant={paid ? "ghost" : "primary"} leadingIcon={ExternalLinkIcon} loading={billing} onClick={openBilling}>{paid ? "Manage billing" : "Upgrade"}</Button>}
          </SettingRow>
        )}
        <SettingRow icon={<HardDriveIcon />} label="Storage">
          <span className={full ? "text-destructive-foreground text-sm" : "text-muted-foreground text-sm tabular-nums"}>
            {usage(size(account.storageBytes), account.storageLimitBytes === null ? null : size(account.storageLimitBytes))}
          </span>
        </SettingRow>
        <SettingRow icon={<Link2Icon />} label="Public links">
          <span className="text-muted-foreground text-sm tabular-nums">{usage(account.shareCount, account.shareLimit)}</span>
        </SettingRow>
      </Section>
      <Section title="Account">
        <SettingRow icon={<KeyRoundIcon />} label="Password">
          <Button size="compact" variant="ghost" onClick={() => setDialog("password")}>Change</Button>
        </SettingRow>
        <SettingRow icon={<UserXIcon />} label="Delete account">
          <Button size="compact" variant="ghost" className="hover:text-destructive-foreground" onClick={() => setDialog("delete")}>Delete</Button>
        </SettingRow>
      </Section>
      <Dialog open={!!dialog} onOpenChange={(open) => !open && setDialog(undefined)}>
        <DialogContent>
          {dialog === "password" ? (
            <PasswordForm title="Change password" action="Change password" fresh onSubmit={(body) => api("POST /api/device-sync/password", { body }).then(() => toastManager.add({ type: "success", title: "Password changed" }))} onDone={() => setDialog(undefined)} />
          ) : (
            dialog === "delete" && (
              <PasswordForm title={`Delete ${account.email}?`} description="Everything on the sync server goes now: synced bookmarks, notes, files and public links. This device keeps its library." action="Delete account" destructive onSubmit={(body) => api("DELETE /api/device-sync/account", { body })} onDone={onDeleted} />
            )
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function PasswordForm({ title, description, action, fresh, destructive, onSubmit, onDone }: {
  title: string; description?: string; action: string; fresh?: boolean; destructive?: boolean;
  onSubmit(body: { password: string; newPassword: string }): Promise<unknown>; onDone(): void;
}) {
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    onSubmit({ password: String(form.get("password")), newPassword: String(form.get("newPassword") ?? "") })
      .then(onDone, fail)
      .finally(() => setBusy(false));
  };
  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="grid gap-3">
        <Input name="password" type="password" required aria-label="Current password" placeholder="Current password" autoComplete="current-password" autoFocus />
        {fresh && <Input name="newPassword" type="password" required minLength={10} aria-label="New password" placeholder="New password" autoComplete="new-password" />}
      </div>
      <DialogFooter>
        <Button type="submit" size="compact" variant={destructive ? "destructive" : "primary"} loading={busy} disabled={busy}>{action}</Button>
      </DialogFooter>
    </form>
  );
}

function SignIn({ onDone }: { onDone(): void }) {
  const [busy, setBusy] = useState<"in" | "up" | "reset">();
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
  // Only server and email are needed, so this skips the password field's validation.
  const forgot = (e: MouseEvent<HTMLButtonElement>) => {
    const form = e.currentTarget.form!;
    const remote = form.elements.namedItem("remote") as HTMLInputElement;
    const email = form.elements.namedItem("email") as HTMLInputElement;
    if (!remote.reportValidity() || !email.reportValidity()) return;
    setBusy("reset");
    api("POST /api/device-sync/password-reset", { body: { remote: remote.value.trim(), email: email.value.trim() } })
      .then(() => toastManager.add({ type: "success", title: "Check your email", description: "If that account exists, a reset link is on its way." }), fail)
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
          <Button type="button" size="compact" variant="ghost" className="me-auto" loading={busy === "reset"} disabled={!!busy} onClick={forgot}>Forgot password?</Button>
          <Button type="submit" value="up" size="compact" variant="ghost" loading={busy === "up"} disabled={!!busy}>Create account</Button>
          <Button type="submit" value="in" size="compact" loading={busy === "in"} disabled={!!busy}>Sign in</Button>
        </div>
      </form>
    </Pane>
  );
}
