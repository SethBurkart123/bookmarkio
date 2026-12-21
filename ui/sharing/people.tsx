import { CheckIcon, ChevronDownIcon, LinkIcon, LockIcon, GlobeIcon } from "lucide-react";
import type { ReactElement } from "react";
import type { PageAccessPanel, PageRef, SharePerson, ShareRole } from "../../src/contracts.ts";
import { DropdownContent, DropdownMenu, DropdownSeparator, DropdownSub, DropdownSubContent, DropdownSubTrigger, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { cn } from "@/lib/utils";

export const ROLE_LABEL: Record<ShareRole, string> = { full: "Full access", edit: "Can edit", comment: "Can comment", view: "Can view" };
export const ROLE_HELP: Record<ShareRole, string> = {
  full: "Edit, share and change who has access",
  edit: "Edit this page and the pages inside it",
  comment: "Read and comment",
  view: "Read only",
};
/** A page as the panel names it; one the server keeps nameless is a page above that you can't open. */
export const pageName = (p?: PageRef) => (!p ? "" : !p.id ? "a page above" : (p.icon ? p.icon + " " : "") + (p.title || "Untitled"));

// The same eight hues the app's tags use, picked by the email so a person keeps their colour everywhere.
const HUES = ["bg-sky-500", "bg-violet-500", "bg-rose-500", "bg-amber-500", "bg-emerald-500", "bg-indigo-500", "bg-orange-500", "bg-teal-500"];
export function hueOf(email: string) {
  let h = 0;
  for (const c of email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

/** A person's initial on their colour: the one their account chose (the same as their caret on a shared page), or one picked from their email. */
export function Avatar({ email, name, color, className }: { email: string; name?: string; color?: string; className?: string }) {
  const own = color && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
  return (
    <span aria-hidden style={own ? { backgroundColor: own } : undefined} className={cn("grid size-8 shrink-0 place-items-center rounded-full font-semibold text-sm text-white uppercase", !own && hueOf(email), className)}>
      {(name || email).trim()[0] ?? "?"}
    </span>
  );
}

/** A name of the account's own, or none when it would only repeat the email. */
const nameOf = (email: string, name?: string) => (name?.trim() && name.trim().toLowerCase() !== email.split("@")[0] ? name.trim() : undefined);

/** The name, or the email when there's no name; under it, the email beside what decides their access. */
function Who({ email, name, you, detail }: { email: string; name?: string; you: boolean; detail?: string }) {
  const named = nameOf(email, name);
  const second = [named && email, detail].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm" title={email}>
        {named ?? email}
        {you && <span className="text-muted-foreground"> (You)</span>}
      </p>
      {second && <p className="truncate text-muted-foreground text-xs" title={second}>{second}</p>}
    </div>
  );
}

/** A quiet trigger that reads as text with a chevron, for the role and access menus. */
export function MenuButton({ label, disabled, className, ...props }: { label: string; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-muted-foreground text-sm outline-none transition-colors",
        "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-foreground",
        "disabled:pointer-events-none disabled:opacity-100",
        className,
      )}
      {...props}
    >
      <span className="truncate">{label}</span>
      {!disabled && <ChevronDownIcon className="size-3.5 opacity-70" />}
    </button>
  );
}

/** The roles someone may hand out, best first; nobody gives more than they have. */
// Can comment waits for comments in the editor; until then it would read the same as Can view.
export const rolesUpTo = (mine: ShareRole): ShareRole[] => (["full", "edit", "view"] as const).filter((r) => (mine === "full" ? true : mine === "edit" ? r !== "full" : r === "view"));

/** Pick a role; with onRemove, a Remove row under them; with a note, a line about what changing it does. */
export function RoleMenu(props: { value: ShareRole | "none"; roles: ShareRole[]; onPick(r: ShareRole): void; onRemove?(): void; onInherit?(): void; inheritLabel?: string; note?: string; trigger: ReactElement; align?: "start" | "end" }) {
  const { value, roles, onPick, onRemove, onInherit, inheritLabel, note, trigger, align = "end" } = props;
  return (
    <DropdownMenu size="compact">
      <DropdownTrigger render={trigger} />
      <DropdownContent align={align} className="w-72" checkedIndex={value === "none" ? undefined : roles.indexOf(value)}>
        {roles.map((r, i) => (
          <MenuItem key={r} index={i} label={ROLE_LABEL[r]} description={ROLE_HELP[r]} checked={r === value} onSelect={() => r !== value && onPick(r)} />
        ))}
        {(onRemove || onInherit) && <DropdownSeparator />}
        {onInherit && <MenuItem index={roles.length} label={inheritLabel ?? "Same as the page above"} onSelect={onInherit} />}
        {onRemove && <MenuItem index={roles.length + (onInherit ? 1 : 0)} label="Remove" destructive onSelect={onRemove} />}
        {note && <p className="mx-2 mt-1 mb-1 border-t pt-2 text-muted-foreground text-xs leading-snug">{note}</p>}
      </DropdownContent>
    </DropdownMenu>
  );
}

/** One person with access: who, where their access comes from, and their role. */
export function PersonRow({ person, panel, onRole, onRemove, onInherit, busy }: { person: SharePerson; panel: PageAccessPanel; onRole(r: ShareRole): void; onRemove(): void; onInherit(): void; busy: boolean }) {
  const role = person.role === "none" ? "view" : person.role;
  const editable = panel.canManage && !person.you;
  const detail = [
    person.pending && "Invited · hasn't joined yet",
    person.role === "none"
      ? "Removed from this page"
      : person.inheritedFrom
        ? "From " + pageName(person.inheritedFrom)
        : person.overrides && `Changed here from ${ROLE_LABEL[person.overrides.role]}`,
  ].filter(Boolean).join(" · ") || undefined;
  return (
    <li className="flex min-h-11 items-center gap-3 py-1">
      <Avatar email={person.email} name={person.name} color={person.color} className={cn(person.pending && "opacity-60")} />
      <Who email={person.email} name={person.name} you={person.you} detail={detail} />
      {editable ? (
        <RoleMenu
          value={person.role}
          roles={rolesUpTo(panel.you.role)}
          onPick={onRole}
          onRemove={person.role === "none" ? undefined : onRemove}
          onInherit={person.overrides || person.role === "none" ? onInherit : undefined}
          inheritLabel={person.overrides || person.role === "none" ? "Same as " + pageName(person.overrides ?? person.inheritedFrom) : undefined}
          note={person.inheritedFrom && person.role !== "none" ? `Changing this here overrides access from ${pageName(person.inheritedFrom)}.` : undefined}
          trigger={<MenuButton label={person.role === "none" ? "No access" : ROLE_LABEL[role]} disabled={busy} />}
        />
      ) : (
        <MenuButton label={person.role === "none" ? "No access" : ROLE_LABEL[role]} disabled />
      )}
    </li>
  );
}

export function OwnerRow({ panel }: { panel: PageAccessPanel }) {
  return (
    <li className="flex min-h-11 items-center gap-3 py-1">
      <Avatar email={panel.owner.email} name={panel.owner.name} color={panel.owner.color} />
      <Who email={panel.owner.email} name={panel.owner.name} you={panel.you.owner} detail="Owner" />
      <MenuButton label="Full access" disabled />
    </li>
  );
}

export const EXPIRY = [
  { value: "never", label: "Never" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;

const day = 86_400_000;
export function expiryText(expiresAt: number | null, expired: boolean) {
  if (expiresAt === null) return "Never";
  if (expired) return "Expired";
  const days = Math.ceil((expiresAt - Date.now()) / day);
  return days <= 1 ? "In less than a day" : `In ${days} days`;
}

/** General access: who the page is open to, and what the link lets them do. */
export function GeneralAccess({ panel, busy, onChange }: { panel: PageAccessPanel; busy: boolean; onChange(body: { audience?: "invited" | "link"; role?: "edit" | "view"; expires?: string; inherit?: true }): void }) {
  const g = panel.general;
  const open = g.audience === "link";
  const Icon = open ? GlobeIcon : LockIcon;
  const override = g.inheritedFrom ? `You'll override general access from ${pageName(g.inheritedFrom)} if you change this.` : undefined;
  const info = !open
    ? "Only the people above can open it."
    : g.expired
      ? "The link has expired, so it opens nothing. Set a new expiry to open it again."
      : g.role === "edit"
        ? "Anyone with the link can read it. People signed in to this server can edit it."
        : "Anyone with the link can read it, without signing in.";
  const audiences = [
    { value: "invited", label: "Only people invited", help: "Only the people above can open it" },
    { value: "link", label: "Anyone with the link", help: "Anyone on the web with the link can open it" },
  ] as const;
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-3">
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", open && !g.expired && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400")}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          {panel.canManage ? (
            <DropdownMenu size="compact">
              <DropdownTrigger render={<MenuButton label={open ? "Anyone with the link" : "Only people invited"} disabled={busy} className="-ms-2 max-w-full text-foreground" />} />
              <DropdownContent className="w-72" checkedIndex={open ? 1 : 0}>
                {audiences.map((a, i) => (
                  <MenuItem key={a.value} index={i} label={a.label} description={a.help} checked={a.value === g.audience} onSelect={() => a.value !== g.audience && onChange({ audience: a.value })} />
                ))}
                {g.canInherit && (
                  <>
                    <DropdownSeparator />
                    <MenuItem index={2} label="Same as the page above" description="Follow the general access of the page this one is in" onSelect={() => onChange({ inherit: true })} />
                  </>
                )}
                {override && <p className="mx-2 mt-1 mb-1 border-t pt-2 text-muted-foreground text-xs leading-snug">{override}</p>}
              </DropdownContent>
            </DropdownMenu>
          ) : (
            <p className="truncate text-sm">{open ? "Anyone with the link" : "Only people invited"}</p>
          )}
          {g.inheritedFrom && <p className="truncate text-muted-foreground text-xs">From {pageName(g.inheritedFrom)}</p>}
        </div>
        {open && panel.canManage && (
          <DropdownMenu size="compact">
            <DropdownTrigger render={<MenuButton label={g.expired ? "Expired" : g.role === "edit" ? "Can edit" : "Can view"} disabled={busy} className={cn(g.expired && "text-destructive")} />} />
            <DropdownContent align="end" className="w-72" checkedIndex={g.role === "edit" ? 0 : 1}>
              <MenuItem index={0} label="Can edit" description="Signed-in people with the link can edit" checked={g.role === "edit"} onSelect={() => g.role !== "edit" && onChange({ role: "edit" })} />
              <MenuItem index={1} label="Can view" description="Anyone with the link can read it" checked={g.role === "view"} onSelect={() => g.role !== "view" && onChange({ role: "view" })} />
              <DropdownSeparator />
              <DropdownSub>
                <DropdownSubTrigger index={2} label="Link expires" description={expiryText(g.expiresAt, g.expired)} />
                <DropdownSubContent className="w-44">
                  {EXPIRY.map((e, i) => (
                    <MenuItem key={e.value} index={i} label={e.label} icon={e.value === "never" && g.expiresAt === null ? CheckIcon : undefined} onSelect={() => onChange({ expires: e.value })} />
                  ))}
                </DropdownSubContent>
              </DropdownSub>
              {override && <p className="mx-2 mt-1 mb-1 border-t pt-2 text-muted-foreground text-xs leading-snug">{override}</p>}
            </DropdownContent>
          </DropdownMenu>
        )}
        {open && !panel.canManage && <MenuButton label={g.role === "edit" ? "Can edit" : "Can view"} disabled />}
      </div>
      <p className="flex items-start gap-2 ps-11 text-muted-foreground text-xs leading-snug">
        {open && <LinkIcon className="mt-px size-3.5 shrink-0" />}
        <span>{info}</span>
      </p>
    </div>
  );
}
