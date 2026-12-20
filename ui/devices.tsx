import { CreditCardIcon, PlugIcon, PuzzleIcon, RadioTowerIcon, ExternalLinkIcon, FileTextIcon, GlobeIcon, HardDriveIcon, KeyRoundIcon, Link2Icon, LogOutIcon, MonitorSmartphoneIcon, RefreshCwIcon, TagIcon, TriangleAlertIcon, UserIcon, UserXIcon } from "lucide-react";
import { Fragment, useEffect, useState, type FormEvent, type MouseEvent } from "react";
import type { CollectionShare, DeviceSyncProgress, DeviceSyncState, PairedBrowser, SyncAccount } from "../src/contracts.ts";
import { ago, api, send } from "./api.ts";
import { Confirm, Pane, Section, SettingRow } from "./controls.tsx";
import { collectionIcon } from "./filters.tsx";
import { CopyButton, type Plugin } from "./integrations.tsx";
import { pageTitle, usePages } from "./notes/pages.ts";
import { runtime } from "./runtime.ts";
import { ShareDialog, targetOf, type ShareRequest } from "./share.tsx";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/fluid/dialog";
import { Input } from "@/components/fluid/input";
import { toastManager } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const fail = (e: Error) => void toastManager.add({ type: "error", title: e.message });

/** Sign in to a sync server, then sync and manage what is shared as public links. */
export function Devices({ plugins }: { plugins: Plugin[] }) {
  const { sync, setSync, loadError, load } = useDeviceSync();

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
  const { remote } = sync;
  const syncing = sync.status === "syncing";
  return (
    <Pane
      icon={<MonitorSmartphoneIcon />}
      title="Devices"
      meta={
        <span className="grid w-full text-muted-foreground text-sm *:truncate">
          <span>{sync.email} on {sync.remote && new URL(sync.remote).host}</span>
          {sync.status !== "error" && <span>{sync.lastSync ? `Synced ${ago(new Date(sync.lastSync).toISOString())}` : "Not synced yet"}</span>}
        </span>
      }
      actions={
        <>
          <Button size="compact" variant="ghost" onClick={() => api("POST /api/device-sync/disconnect").then(load, fail)}>Sign out</Button>
          {/* Disabled but busy keeps full strength; the label says what is happening instead of a bare spinner. */}
          <Button size="compact" variant="tertiary" leadingIcon={RefreshCwIcon} disabled={syncing} aria-busy={syncing} className={syncing ? "[&_svg]:animate-spin" : undefined} onClick={syncNow}>
            {syncing ? "Syncing" : "Sync now"}
          </Button>
        </>
      }
    >
      {sync.status === "error" && (
        <Alert variant="error">
          <TriangleAlertIcon />
          <AlertTitle>{sync.error}</AlertTitle>
        </Alert>
      )}
      {sync.progress && <SyncProgress progress={sync.progress} className="rounded-xl border px-4 py-3" />}
      {remote && (
        <Section title="Web">
          <SettingRow icon={<GlobeIcon />} label="Web and mobile app">
            <CopyButton size="compact" variant="ghost" text={() => remote}>Copy link</CopyButton>
            <Button size="compact" variant="ghost" leadingIcon={ExternalLinkIcon} render={<a href={remote} target="_blank" rel="noreferrer" />}>Open</Button>
          </SettingRow>
        </Section>
      )}
      {!runtime.hosted && <Browsers />}
      <Fragment key={`${remote} ${sync.email}`}>
        <Shared plugins={plugins} />
        <Account onDeleted={load} />
      </Fragment>
    </Pane>
  );
}

/** The hosted web app's account: who is signed in, their public links, plan and password. */
export function HostedAccount({ plugins, email }: { plugins: Plugin[]; email: string | null }) {
  return (
    <Pane
      icon={<UserIcon />}
      title="Account"
      meta={<span className="truncate text-muted-foreground text-sm">{email}</span>}
    >
      <Shared plugins={plugins} />
      <Account onDeleted={() => location.reload()} />
    </Pane>
  );
}

/** What this account shares as public links, each with its link, its share dialog and a way to stop. */
function Shared({ plugins }: { plugins: Plugin[] }) {
  const [shares, setShares] = useState<CollectionShare[]>([]);
  const [sharing, setSharing] = useState<ShareRequest>();
  const pages = usePages() ?? [];
  const loadShares = () => api("GET /api/device-sync/shares").then(setShares, fail);
  useEffect(() => void loadShares(), []);
  const nameOf = (id: string) => plugins.find((p) => p.id === id)?.name ?? id;
  return (
    <>
      {shares.length > 0 && (
        <Section title="Shared">
          {shares.map((s) => {
            const [name, detail, Icon] =
              s.kind === "source" ? [s.collection, nameOf(s.plugin), collectionIcon(s.collection)]
              : s.kind === "tag" ? [s.targetId, "Tag", TagIcon]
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
      <ShareDialog request={sharing} onClose={() => (setSharing(undefined), void loadShares())} />
    </>
  );
}

/** This device's sync state, polled fast while a run is going so its progress moves. */
export function useDeviceSync() {
  const [sync, setSync] = useState<DeviceSyncState>();
  const [loadError, setLoadError] = useState<string>();
  const load = () => api("GET /api/device-sync").then(state => { setLoadError(undefined); setSync(state); }, (e: Error) => setLoadError(e.message));
  const syncing = sync?.status === "syncing";
  // Also while idle: background runs start on their own. The hosted app has no device of its own to sync.
  useEffect(() => {
    if (runtime.hosted) return;
    void load();
    const timer = setInterval(load, syncing ? 500 : 2000);
    return () => clearInterval(timer);
  }, [syncing]);
  return { sync, setSync, loadError, load };
}

const PHASES: Record<DeviceSyncProgress["phase"], string> = {
  preparing: "Preparing", uploading_changes: "Sending changes", downloading_changes: "Receiving changes",
  uploading_media: "Uploading files", downloading_media: "Downloading files",
};
const number = new Intl.NumberFormat();

/** The phase, its own count, and how far through it (undefined while the total is unknown). The bar follows the number shown beside it. */
export function syncPhase(p: DeviceSyncProgress) {
  const media = p.phase.endsWith("media");
  const [done, total] = !media ? [p.changesDone, p.changesTotal] : p.bytesTotal ? [p.bytesDone, p.bytesTotal] : [p.filesDone, p.filesTotal];
  const count = !total ? "" : media && p.bytesTotal ? usage(size(done), size(total)) : usage(number.format(done), number.format(total));
  return { label: PHASES[p.phase], count, files: media && p.filesTotal ? usage(p.filesDone, p.filesTotal) : "", fraction: total ? Math.min(1, done / total) : undefined };
}

/** A sync run's phase and bar; also used by the hosted app. */
export function SyncProgress({ progress, className }: { progress: DeviceSyncProgress; className?: string }) {
  const { label, count, files, fraction } = syncPhase(progress);
  return (
    <div className={cn("grid gap-2", className)} role="status">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span>{label} {files && <span className="text-muted-foreground tabular-nums">{files}</span>}</span>
        <span className="text-muted-foreground tabular-nums">{count}</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={fraction === undefined ? undefined : Math.round(fraction * 100)} className="h-1.5 overflow-hidden rounded-full bg-muted">
        {/* An unknown total pulses at full width rather than faking a position. */}
        <div className={cn("h-full rounded-full bg-primary transition-[width] duration-500 ease-out", fraction === undefined && "w-full animate-pulse opacity-40")} style={fraction === undefined ? undefined : { width: `${fraction * 100}%` }} />
      </div>
    </div>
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
        {/* Here, not in the header, where a phone puts the dialog's close button. */}
        {runtime.hosted && (
          <SettingRow icon={<LogOutIcon />} label="Sign out">
            <Button size="compact" variant="ghost" onClick={() => send("POST", "/web/logout").then(() => location.reload(), fail)}>Sign out</Button>
          </SettingRow>
        )}
        <SettingRow icon={<UserXIcon />} label="Delete account">
          <Button size="compact" variant="ghost" className="hover:text-destructive-foreground" onClick={() => setDialog("delete")}>Delete</Button>
        </SettingRow>
      </Section>
      <Dialog open={!!dialog} onOpenChange={(open) => !open && setDialog(undefined)}>
        <DialogContent>
          {dialog === "password" ? (
            <PasswordForm title="Change password" action="Change password" fresh onSubmit={(body) => api("POST /api/device-sync/password", { body }).then(() => toastManager.add({ type: "success", title: "Password changed" }))} onDone={() => (runtime.hosted ? location.reload() : setDialog(undefined))} />
          ) : (
            dialog === "delete" && (
              <PasswordForm title={`Delete ${account.email}?`} description={`Everything on the sync server goes now: synced bookmarks, notes, files and public links.${runtime.hosted ? "" : " This device keeps its library."}`} action="Delete account" destructive onSubmit={(body) => api("DELETE /api/device-sync/account", { body })} onDone={onDeleted} />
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
      {!runtime.hosted && <Browsers />}
    </Pane>
  );
}

/**
 * Browsers paired with this library through the extension. The extension on this computer pairs by itself; Firefox, Edge
 * or a browser on another computer enters the 6-digit code shown here.
 */
function Browsers() {
  const [list, setList] = useState<PairedBrowser[]>([]);
  const [code, setCode] = useState<{ code: string; expiresAt: string }>();
  const [listen, setListen] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // One code request at a time: each replaces the last code, so an earlier answer arriving late would show a dead code.
  const [asking, setAsking] = useState(false);
  const load = () => api("GET /api/capture/browsers").then((next) => (setList(next), next), fail);
  const showListen = (r: { listen: string | null }) => (setListen(r.listen), setDraft(r.listen ?? ""));
  useEffect(() => {
    void load();
    void api("GET /api/capture/listen").then(showListen, fail);
  }, []);
  // While a code is up, the browser that takes it shows up here on its own, and the code is used up.
  useEffect(() => {
    if (!code) return;
    const before = list.length;
    const timer = setInterval(() => {
      if (Date.parse(code.expiresAt) < Date.now()) setCode(undefined);
      void load().then((next) => next && next.length > before && setCode(undefined));
    }, 2000);
    return () => clearInterval(timer);
  }, [code]);
  const saveListen = (value: string | null) => api("PUT /api/capture/listen", { body: { listen: value } }).then(showListen, fail);
  return (
    <Section title="Browser extension" action={<Button size="compact" variant="ghost" leadingIcon={PlugIcon} disabled={asking} onClick={() => (setAsking(true), void api("POST /api/capture/code").then(setCode, fail).finally(() => setAsking(false)))}>Pair a browser</Button>}>
      {code && (
        <div className="flex items-center gap-4 px-4 py-3">
          <span className="font-semibold text-xl tabular-nums tracking-[0.25em]">{code.code.slice(0, 3)} {code.code.slice(3)}</span>
          <span className="text-muted-foreground text-sm">Enter this in the extension's setup. It works once, for ten minutes.</span>
        </div>
      )}
      {list.map((b) => (
        <SettingRow key={b.id} icon={<PuzzleIcon />} label={<>{b.name} <span className="text-muted-foreground">{b.lastSeenAt ? `seen ${ago(b.lastSeenAt)}` : `paired ${ago(b.pairedAt)}`}</span></>}>
          <Confirm label={`Unpair ${b.name}`} question={`Unpair ${b.name}?`} description="It stops saving and capturing until it pairs again. The extension on this computer pairs again by itself." onConfirm={() => api("DELETE /api/capture/browsers/:id", { id: b.id }).then(load, fail)} />
        </SettingRow>
      ))}
      {!list.length && !code && (
        <SettingRow icon={<PuzzleIcon />} label={<span className="text-muted-foreground">The extension in Chrome on this computer pairs by itself. Pair Firefox, Edge or another computer with a code.</span>} />
      )}
      <SettingRow icon={<RadioTowerIcon />} label={<>Browsers on other computers <span className="text-muted-foreground">{listen ? `listening on ${listen}` : "off"}</span></>}>
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void saveListen(draft.trim() || null))}>
          <Input aria-label="Listen address" placeholder="0.0.0.0:4748" value={draft} onChange={(e) => setDraft(e.target.value)} className="w-40" />
          <Button type="submit" size="compact" variant="ghost">{draft.trim() ? "Listen" : "Turn off"}</Button>
        </form>
      </SettingRow>
    </Section>
  );
}
