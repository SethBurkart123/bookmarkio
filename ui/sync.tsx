// Joining or hosting a sync server, and what a signed-in person manages there: their name and colour, their devices,
// the people on the server (admins), and this computer's own server when it hosts one.
import { CheckIcon, LaptopIcon, MonitorSmartphoneIcon, PaletteIcon, PlusIcon, RouterIcon, ServerIcon, ShieldIcon, SmartphoneIcon, TicketIcon, UserRoundIcon, UsersIcon, WifiIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { DeviceSyncState, Hosting, SyncDevice, SyncInvite, SyncPerson, SyncRegistration, SyncRole, SyncServerInfo, SyncServerSettings } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, Section, SettingRow } from "./controls.tsx";
import { CopyButton } from "./integrations.tsx";
import { initials, refreshMe } from "./notes/live.ts";
import { qr } from "./qr.ts";
import { Button } from "@/components/fluid/button";
import { Input } from "@/components/fluid/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/fluid/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { toastManager } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const fail = (e: Error) => void toastManager.add({ type: "error", title: e.message });
/** The same palette the server hands out, so a picked colour reads on carets in both themes. */
export const PERSON_COLORS = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#65a30d", "#c026d3", "#ea580c"];
const REGISTRATION = { open: "Anyone with the address", invite: "People with an invite", closed: "Nobody new" } as const;

/** A person's initials on their colour. */
export function PersonAvatar({ name, color, size = "md", className }: { name: string; color: string; size?: "sm" | "md" | "lg"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("presence-avatar grid shrink-0 select-none place-items-center rounded-full font-semibold text-white", size === "sm" ? "size-6 text-[10px]" : size === "md" ? "size-8 text-xs" : "size-10 text-sm", className)}
      style={{ "--person": color } as React.CSSProperties}
    >
      {initials(name)}
    </span>
  );
}

/** A row label with a quieter second line, as every two-line row on these screens shows it. */
function TwoLine({ title, detail, mono }: { title: ReactNode; detail?: ReactNode; mono?: boolean }) {
  return (
    <span className="grid leading-5">
      <span className={cn("truncate", mono && "font-mono text-[13px]")}>{title}</span>
      {detail && <span className="truncate text-muted-foreground text-xs">{detail}</span>}
    </span>
  );
}

// ---- signed out: join a server, or host one here ----

/** Signed out: the two ways to start syncing, each a short form. */
export function Connect({ onDone, hosting }: { onDone(): void; hosting: boolean }) {
  const [mode, setMode] = useState<"join" | "host">("join");
  return (
    <div className="grid gap-5">
      <p className="text-muted-foreground text-sm">
        Sync this library to your phone and other computers, and edit pages with other people at the same time.
      </p>
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="How to sync">
        <Choice icon={<ServerIcon />} title="Join a server" detail="One you or a friend runs, at home or over Tailscale." checked={mode === "join"} onSelect={() => setMode("join")} />
        {hosting && <Choice icon={<RouterIcon />} title="Host on this computer" detail="Your phone and other computers sync with this one." checked={mode === "host"} onSelect={() => setMode("host")} />}
      </div>
      {mode === "join" ? <Join onDone={onDone} /> : <Host onDone={onDone} />}
    </div>
  );
}

function Choice({ icon, title, detail, checked, onSelect }: { icon: ReactNode; title: string; detail: string; checked: boolean; onSelect(): void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "flex items-start gap-3 rounded-xl border bg-card p-4 text-start shadow-xs/5 outline-none transition-[border-color,background-color] hover:border-ring/40 focus-visible:ring-2 focus-visible:ring-ring",
        checked && "border-brand bg-brand/[0.04] hover:border-brand",
      )}
    >
      <span className={cn("mt-px shrink-0 [&_svg]:size-4.5", checked ? "text-brand" : "text-muted-foreground")}>{icon}</span>
      <span className="grid gap-0.5">
        <span className="font-medium text-sm">{title}</span>
        <span className="text-muted-foreground text-sm">{detail}</span>
      </span>
    </button>
  );
}

type Probe = { state: "idle" } | { state: "checking" } | { state: "found"; info: SyncServerInfo & { remote: string } } | { state: "error"; message: string };

/** Asks the address what it is while it is typed: its name and whether joining needs an invite. */
function useProbe(address: string) {
  const [probe, setProbe] = useState<Probe>({ state: "idle" });
  useEffect(() => {
    const value = address.trim();
    if (!value || !/[.:]|^localhost$/.test(value)) return setProbe({ state: "idle" });
    let live = true;
    setProbe({ state: "checking" });
    const timer = setTimeout(() => {
      api("POST /api/device-sync/probe", { body: { remote: value } }).then(
        (info) => live && setProbe({ state: "found", info }),
        (e: Error) => live && setProbe({ state: "error", message: e.message }),
      );
    }, 450);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [address]);
  return probe;
}

function ServerStatus({ probe }: { probe: Probe }) {
  if (probe.state === "idle") return <p className="text-muted-foreground text-xs">Like http://my-mac.tailnet.ts.net:4786 or https://sync.example.com</p>;
  if (probe.state === "checking") return <p className="flex items-center gap-2 text-muted-foreground text-xs" role="status"><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />Looking for the server…</p>;
  if (probe.state === "error") return <p className="flex items-start gap-2 text-destructive-foreground text-xs" role="status"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" />{probe.message}</p>;
  const { info } = probe;
  const join = info.firstRun ? "No accounts yet: the first one becomes its admin" : info.registration === "invite" ? "Creating an account needs an invite code" : info.registration === "closed" ? "Not taking new accounts" : "Anyone can create an account";
  return (
    <p className="flex items-center gap-2 text-xs" role="status">
      <span className="size-1.5 rounded-full bg-emerald-500" />
      <span className="font-medium">{info.name}</span>
      <span className="text-muted-foreground">{info.protocol < 2 ? "An older server: pages sync, without live editing" : join}</span>
    </p>
  );
}

function Join({ onDone }: { onDone(): void }) {
  const [address, setAddress] = useState("");
  const probe = useProbe(address);
  const found = probe.state === "found" ? probe.info : undefined;
  const [tab, setTab] = useState<"in" | "up">("in");
  const [busy, setBusy] = useState<"submit" | "reset">();
  // A fresh server's first person creates the account that runs it.
  useEffect(() => {
    if (found?.firstRun) setTab("up");
  }, [found?.firstRun]);
  const register = tab === "up";
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    setBusy("submit");
    api("POST /api/device-sync/connect", {
      body: { remote: address.trim(), email: field("email"), password: String(form.get("password")), register, name: field("name") || undefined, invite: field("invite") || undefined },
    })
      .then(() => (void refreshMe(), onDone()), fail)
      .finally(() => setBusy(undefined));
  };
  const forgot = (e: React.MouseEvent<HTMLButtonElement>) => {
    const email = e.currentTarget.form!.elements.namedItem("email") as HTMLInputElement;
    if (!email.reportValidity()) return;
    setBusy("reset");
    api("POST /api/device-sync/password-reset", { body: { remote: found?.remote ?? address.trim(), email: email.value.trim() } })
      .then(() => toastManager.add({ type: "success", title: "Check your email", description: "If that account exists, a reset link is on its way." }), fail)
      .finally(() => setBusy(undefined));
  };
  return (
    <form className="grid gap-4 rounded-xl border bg-card p-5 shadow-xs/5" onSubmit={submit}>
      <label className="grid gap-1.5">
        <span className="font-medium text-sm">Server address</span>
        <Input name="remote" required autoFocus spellCheck={false} autoCapitalize="off" placeholder="my-mac.tailnet.ts.net:4786" value={address} onChange={(e) => setAddress(e.target.value)} />
        <ServerStatus probe={probe} />
      </label>
      {found && (
        <>
          <SegmentedControl size="sm" role="tablist" aria-label="Account" className="w-full">
            {(["in", "up"] as const).map((value) => (
              <SegmentedControlItem key={value} role="tab" aria-selected={tab === value} data-pressed={tab === value ? "" : undefined} className="flex-1" onClick={() => setTab(value)}>
                {value === "in" ? "Sign in" : "Create account"}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <div className="grid gap-3">
            {register && <Field label="Your name" hint="Shown to others beside your cursor"><Input name="name" required maxLength={60} autoComplete="name" placeholder="Ada Lovelace" /></Field>}
            <Field label="Email"><Input name="email" type="email" required autoComplete="username" placeholder="you@example.com" /></Field>
            <Field label="Password" hint={register ? "At least 10 characters" : undefined}>
              <Input name="password" type="password" required minLength={register ? 10 : undefined} autoComplete={register ? "new-password" : "current-password"} />
            </Field>
            {register && found.registration === "invite" && !found.firstRun && (
              <Field label="Invite code" hint="Ask the server's admin for one"><Input name="invite" required spellCheck={false} autoCapitalize="characters" placeholder="ABCD-EFGH" className="font-mono tracking-widest" /></Field>
            )}
          </div>
          <p className="text-muted-foreground text-xs">This library and the one on the server merge: nothing on either side is lost.</p>
          <div className="flex items-center justify-end gap-2">
            {!register && <Button type="button" size="compact" variant="ghost" className="me-auto" loading={busy === "reset"} disabled={!!busy} onClick={forgot}>Forgot password?</Button>}
            <Button type="submit" size="compact" loading={busy === "submit"} disabled={!!busy || (register && found.registration === "closed" && !found.firstRun)}>
              {register ? "Create account and sync" : "Sign in and sync"}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="flex items-baseline justify-between gap-2 font-medium text-sm">
        {label}
        {hint && <span className="font-normal text-muted-foreground text-xs">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Host({ onDone }: { onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [hosting, setHosting] = useState<Hosting>();
  useEffect(() => void api("GET /api/hosting").then(setHosting, () => {}), []);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    api("PUT /api/hosting", { body: { enabled: true, name: String(form.get("name")).trim(), email: String(form.get("email")).trim(), password: String(form.get("password")) } })
      .then(() => (void refreshMe(), onDone()), fail)
      .finally(() => setBusy(false));
  };
  const reach = hosting?.addresses.filter((a) => a.kind !== "local") ?? [];
  return (
    <form className="grid gap-4 rounded-xl border bg-card p-5 shadow-xs/5" onSubmit={submit}>
      <p className="text-muted-foreground text-sm">
        Other devices connect on the same Wi-Fi or over Tailscale while Bookmarkio is open here. You can move to a separate server later.
      </p>
      {reach.length > 0 && (
        <ul className="grid gap-1.5 rounded-lg bg-muted/60 px-3 py-2.5">
          {reach.slice(0, 3).map((a) => (
            <li key={a.url} className="flex items-center gap-2 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
              {a.kind.startsWith("tailscale") ? <ShieldIcon /> : <WifiIcon />}
              <span className="font-mono">{a.url}</span>
              <span className="ms-auto text-muted-foreground">{a.label}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground text-sm">Create your account on it. You'll be its admin, and your other devices sign in with it.</p>
      <div className="grid gap-3">
        <Field label="Your name" hint="Shown to others beside your cursor"><Input name="name" required maxLength={60} autoComplete="name" placeholder="Ada Lovelace" /></Field>
        <Field label="Email"><Input name="email" type="email" required autoComplete="username" placeholder="you@example.com" /></Field>
        <Field label="Password" hint="At least 10 characters"><Input name="password" type="password" required minLength={10} autoComplete="new-password" /></Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="compact" loading={busy} disabled={busy}>Start hosting</Button>
      </div>
    </form>
  );
}

// ---- signed in ----

/** Name and colour: what others see beside this person's cursor and in a page's avatars. */
export function Profile({ user, onChange }: { user: SyncPerson; onChange(): void }) {
  const [name, setName] = useState(user.name);
  useEffect(() => setName(user.name), [user.name]);
  const save = (patch: { name?: string; color?: string }) =>
    api("PATCH /api/me", { body: patch }).then(() => (void refreshMe(), onChange()), fail);
  return (
    <Section title="You">
      <SettingRow icon={<UserRoundIcon />} label="Name">
        <form onSubmit={(e) => (e.preventDefault(), name.trim() && name.trim() !== user.name && void save({ name: name.trim() }))}>
          <Input aria-label="Name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== user.name && void save({ name: name.trim() })} className="w-52" />
        </form>
      </SettingRow>
      <SettingRow icon={<PaletteIcon />} label="Cursor colour">
        <div className="flex gap-1.5" role="radiogroup" aria-label="Cursor colour">
          {PERSON_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={user.color === color}
              aria-label={color}
              onClick={() => user.color !== color && void save({ color })}
              className="presence-avatar grid size-5 place-items-center rounded-full outline-none ring-offset-2 ring-offset-card transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring aria-checked:ring-2 aria-checked:ring-(--person)"
              style={{ "--person": color } as React.CSSProperties}
            >
              {user.color === color && <CheckIcon className="size-3 text-white" strokeWidth={3} />}
            </button>
          ))}
        </div>
      </SettingRow>
    </Section>
  );
}

export const isLoopback = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url);

/** A QR code the iPhone camera or app scans for a server's address, and an invite while there is a fresh one. */
export function ConnectQr({ addresses, invite }: { addresses: { url: string; kind?: string }[]; invite?: string }) {
  const [picked, setPicked] = useState<string>();
  // A phone beside this computer is most likely on its Wi-Fi; 169.254 is an interface that got no address.
  const url = (addresses.find((a) => a.url === picked) ?? addresses.find((a) => a.kind === "lan" && !a.url.includes("//169.254.")) ?? addresses[0])?.url;
  if (!url || url.length > 150) return null; // shortcut: a longer address outgrows the encoder's ten versions; add more if one ever does
  const modules = qr(`bookmarkio://connect?server=${encodeURIComponent(url)}${invite ? `&invite=${encodeURIComponent(invite)}` : ""}`);
  const size = modules.length + 8; // four light modules all round, which scanners need
  return (
    <div className="flex flex-wrap items-center gap-4 px-4 py-3">
      {/* Black on white in both themes: not every scanner reads an inverted code. */}
      <svg role="img" aria-label={`QR code to connect to ${url}`} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-40 shrink-0 rounded-lg border">
        <rect width={size} height={size} fill="#fff" />
        <path fill="#000" d={modules.map((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("")).join("")} />
      </svg>
      <div className="grid min-w-52 flex-1 gap-2">
        <p className="text-muted-foreground text-sm">Scan with your iPhone's camera or the Bookmarkio app.{invite && ` Includes invite code ${invite}.`}</p>
        {addresses.length > 1 && (
          <Select size="compact" value={url} onValueChange={(next) => next && setPicked(next)}>
            <SelectTrigger aria-label="Address in the QR code" className="w-full" />
            <SelectContent>
              {addresses.map((a, i) => <SelectItem key={a.url} value={a.url} index={i}>{a.url}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
    </div>
  );
}

/** This computer's own server: where other devices reach it, and turning it off. */
export function HostedHere({ invite, onStopped }: { invite?: string; onStopped(): void }) {
  const [hosting, setHosting] = useState<Hosting>();
  useEffect(() => {
    const load = () => api("GET /api/hosting").then(setHosting, () => {});
    void load();
    const timer = setInterval(load, 10_000); // Tailscale and Wi-Fi addresses come and go
    return () => clearInterval(timer);
  }, []);
  if (!hosting?.enabled) return null;
  const reach = hosting.addresses.filter((a) => a.kind !== "local");
  return (
    <Section title="This computer's server">
      {hosting.error && <SettingRow icon={<RouterIcon />} label={<span className="text-destructive-foreground">{hosting.error}</span>} />}
      {reach.map((a) => (
        <SettingRow key={a.url} icon={a.kind.startsWith("tailscale") ? <ShieldIcon /> : <WifiIcon />} label={<TwoLine mono title={a.url} detail={a.label} />} className="min-h-14">
          <CopyButton size="compact" variant="ghost" text={() => a.url}>Copy</CopyButton>
        </SettingRow>
      ))}
      {!reach.length && <SettingRow icon={<WifiIcon />} label={<span className="text-muted-foreground">Connect to Wi-Fi or Tailscale to reach this server from other devices.</span>} />}
      <ConnectQr addresses={reach} invite={invite} />
      <p className="px-4 py-3 text-muted-foreground text-xs leading-5">Sign in at one of these addresses on your phone or another computer. Keep Bookmarkio open here while they sync.</p>
      <SettingRow icon={<RouterIcon />} label={<>Hosting <span className="text-muted-foreground">on port {hosting.port}</span></>}>
        <Confirm text="Stop hosting" label="Stop hosting" question="Stop hosting sync on this computer?" description="Other devices stop syncing with it. Their libraries, and this one, stay as they are." onConfirm={() => api("PUT /api/hosting", { body: { enabled: false } }).then(onStopped, fail)} />
      </SettingRow>
    </Section>
  );
}

const deviceIcon = (name: string) => (/iphone|android|phone|pixel|ipad/i.test(name) ? <SmartphoneIcon /> : /web|browser|safari|chrome|firefox/i.test(name) ? <MonitorSmartphoneIcon /> : <LaptopIcon />);

/** Every device signed in to this account, newest first; any but this one can be signed out. */
export function SignedInDevices() {
  const [list, setList] = useState<SyncDevice[]>();
  const load = () => api("GET /api/device-sync/devices").then((all) => setList([...all].sort((a, b) => Number(b.current) - Number(a.current))), () => setList([]));
  useEffect(() => void load(), []);
  if (!list?.length) return null;
  return (
    <Section title="Signed-in devices">
      {list.map((d) => (
        <SettingRow key={d.id} icon={deviceIcon(d.name)} label={<TwoLine title={d.name} detail={d.current ? "This device" : d.lastSeen ? `Active ${ago(new Date(d.lastSeen).toISOString())}` : "Signed in"} />} className="min-h-14">
          {!d.current && <Confirm text="Sign out" label={`Sign out ${d.name}`} question={`Sign out ${d.name}?`} description="It stops syncing until someone signs in on it again. Its library stays on it." onConfirm={() => api("DELETE /api/device-sync/devices/:id", { id: d.id }).then(load, fail)} />}
        </SettingRow>
      ))}
    </Section>
  );
}

type Person = SyncPerson & { createdAt: number | null; lastSeen: number | null };

/** For an admin: who is on the server, inviting more, and who may join. */
export function People({ sync, me, onCode }: { sync: DeviceSyncState; me: SyncPerson; onCode(code?: string): void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [invites, setInvites] = useState<SyncInvite[]>([]);
  const [fresh, setFresh] = useState<SyncInvite>();
  const [settings, setSettings] = useState<SyncServerSettings>();
  const [inviting, setInviting] = useState(false);
  const load = () =>
    Promise.all([
      api("GET /api/device-sync/people").then(setPeople),
      api("GET /api/device-sync/invites").then(setInvites),
      api("GET /api/device-sync/server").then(setSettings),
    ]).catch(fail);
  useEffect(() => void load(), []);
  const invite = () => {
    setInviting(true);
    api("POST /api/device-sync/invites", { body: { maxUses: 1, days: 7 } })
      .then((i) => (setFresh(i), load()), fail)
      .finally(() => setInviting(false));
  };
  // The QR code above carries the new code while it is shown here, if joining needs one.
  const code = settings?.registration === "invite" ? fresh?.code : undefined;
  useEffect(() => (onCode(code), () => onCode(undefined)), [code]);
  const server = sync.server?.name ?? "this server";
  // Hosted on this computer, the app reaches its server on loopback: an invite gives the address others can reach.
  const [reachable, setReachable] = useState<string>();
  const loopback = isLoopback(sync.remote ?? "");
  useEffect(() => {
    if (loopback) void api("GET /api/hosting").then((h) => setReachable(h.addresses.find((a) => a.kind !== "local")?.url), () => {});
  }, [loopback]);
  return (
    <Section title={`People on ${server}`} action={<Button size="compact" variant="ghost" leadingIcon={PlusIcon} loading={inviting} onClick={invite}>Invite someone</Button>}>
      {fresh?.code && <InviteCode invite={fresh} remote={(loopback ? reachable : sync.remote) ?? sync.remote ?? ""} onClose={() => setFresh(undefined)} />}
      {people.map((p) => (
        <SettingRow key={p.id} icon={<PersonAvatar name={p.name} color={p.color} size="sm" />} label={<TwoLine title={<>{p.name}{p.id === me.id && <span className="text-muted-foreground"> (you)</span>}</>} detail={<>{p.email}{p.lastSeen ? ` · active ${ago(new Date(p.lastSeen).toISOString())}` : ""}</>} />} className="min-h-14">
          {p.id === me.id ? (
            // Lined up with the role menus and remove buttons on the other rows.
            <>
              <span className="w-32 ps-3 text-muted-foreground text-sm">{p.role === "admin" ? "Admin" : "Member"}</span>
              <span aria-hidden className="size-8 sm:size-7" />
            </>
          ) : (
            <>
              <Select size="compact" value={p.role} onValueChange={(role) => role && role !== p.role && void api("PATCH /api/device-sync/people/:id", { id: p.id, body: { role: role as SyncRole } }).then(load, fail)}>
                <SelectTrigger aria-label={`${p.name}'s role`} className="w-32" />
                <SelectContent>
                  <SelectItem value="member" index={0}>Member</SelectItem>
                  <SelectItem value="admin" index={1}>Admin</SelectItem>
                </SelectContent>
              </Select>
              <Confirm label={`Remove ${p.name}`} question={`Remove ${p.name} from ${server}?`} description="Their account and everything they synced to this server is deleted. Their own devices keep their libraries." onConfirm={() => api("DELETE /api/device-sync/people/:id", { id: p.id }).then(load, fail)} />
            </>
          )}
        </SettingRow>
      ))}
      {invites.filter((i) => i.id !== fresh?.id).map((i) => (
        <SettingRow key={i.id} icon={<TicketIcon />} label={<TwoLine title={<>Invite <span className="text-muted-foreground">ending in <span className="font-mono text-[13px]">{i.hint}</span></span></>} detail={`${i.maxUses > 1 ? `${i.uses} of ${i.maxUses} used` : "Not used yet"} · expires ${new Date(i.expires).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`} />} className="min-h-14">
          <Confirm label="Revoke invite" question="Revoke this invite?" description="Its code stops working." onConfirm={() => api("DELETE /api/device-sync/invites/:id", { id: i.id }).then(load, fail)} />
        </SettingRow>
      ))}
      {settings && (
        <SettingRow icon={<UsersIcon />} label="Who can create an account">
          <Select size="compact" value={settings.registration} disabled={settings.registrationLocked} onValueChange={(registration) => registration && void api("PATCH /api/device-sync/server", { body: { registration: registration as SyncRegistration } }).then(setSettings, fail)}>
            <SelectTrigger aria-label="Who can create an account" className="w-56" />
            <SelectContent>
              {(Object.keys(REGISTRATION) as (keyof typeof REGISTRATION)[]).map((value, i) => (
                <SelectItem key={value} value={value} index={i}>{REGISTRATION[value]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      )}
    </Section>
  );
}

/** A new invite's code, shown once: what to send, and the address it is for. */
function InviteCode({ invite, remote, onClose }: { invite: SyncInvite; remote: string; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), []);
  const message = `Join me on Bookmarkio.\nServer: ${remote}\nInvite code: ${invite.code}`;
  return (
    <div ref={ref} className="flex flex-wrap items-center gap-x-4 gap-y-3 bg-brand/[0.04] px-4 py-3">
      <span className="grid gap-0.5">
        <span className="font-mono font-semibold text-xl tracking-[0.12em]" aria-label={`Invite code ${invite.code}`}>{invite.code}</span>
        <span className="text-muted-foreground text-xs">Works once, for 7 days. It's shown only now.</span>
      </span>
      <span className="ms-auto flex items-center gap-2">
        <CopyButton size="compact" variant="tertiary" text={() => message}>Copy invite</CopyButton>
        <CopyButton size="compact" variant="ghost" text={() => invite.code!}>Copy code</CopyButton>
        <Button size="compact" variant="ghost" onClick={onClose}>Done</Button>
      </span>
    </div>
  );
}
