import { Popover } from "@base-ui/react/popover";
import { ArrowLeftIcon, CircleHelpIcon, CloudOffIcon, CornerDownRightIcon, GlobeIcon, LockIcon, Settings2Icon, UsersIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ROLE_LABEL, type Api, type PageAccessPanel, type ShareRole } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { CopyButton } from "../integrations.tsx";
import { Button } from "@/components/fluid/button";
import { Switch } from "@/components/fluid/switch";
import { popupSurfaceClass } from "@/lib/popup";
import { cn } from "@/lib/utils";
import { GeneralAccess, MenuButton, OwnerRow, PersonRow, RoleMenu, pageName } from "./people.tsx";
import { PublishTab } from "./publish.tsx";
import { openPage } from "../notes/pages.ts";

type View = "share" | "publish" | "advanced" | "help";
/** A page of this library is its id; someone else's page, opened from Shared with you, is <owner>/<page>. */
const addressOf = (page: string) => {
  const shared = /^(\d+)\/(.+)$/.exec(page);
  return shared ? { owner: shared[1]!, id: shared[2]! } : { owner: "me", id: page };
};
/** The panel's routes that change something and answer the whole panel. */
type PanelChange = Extract<keyof Api, `${"POST" | "PATCH"} /api/device-sync/page-access/:owner/:id/${"invite" | "members" | "general" | "reset-link" | "settings" | "restore"}`>;
type Change = <R extends PanelChange>(route: R, ...body: Api[R] extends { in: infer B } ? [B] : []) => Promise<boolean>;

let asked: string | undefined; // a page whose panel was asked for before its Share button was there to open it

/** Opens the page and its Share panel, from anywhere (the page tree's menu). */
export function sharePage(id: string) {
  asked = id;
  openPage(id);
  dispatchEvent(new CustomEvent("bookmarkest:share-page", { detail: { id } }));
}

/** The top bar's Share button for an open page; the menu in the page tree opens it too. */
export function ShareButton({ pageId }: { pageId: string }) {
  const [open, setOpen] = useState(() => asked === pageId);
  const [view, setView] = useState<View>("share");
  useEffect(() => {
    asked = undefined;
    const show = (e: Event) => {
      const { id, tab } = (e as CustomEvent<{ id: string; tab?: View }>).detail;
      if (id !== pageId) return;
      setView(tab ?? "share");
      setOpen(true);
    };
    addEventListener("bookmarkest:share-page", show);
    return () => removeEventListener("bookmarkest:share-page", show);
  }, [pageId]);
  return (
    <Popover.Root open={open} onOpenChange={(next) => (setOpen(next), next || setTimeout(() => setView("share"), 200))}>
      <Popover.Trigger render={<Button variant="ghost" size="compact" />}>Share</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={8} className="z-50">
          <Popover.Popup
            aria-label="Share this page"
            className={cn(popupSurfaceClass, "w-[min(30rem,calc(100vw-1rem))] origin-(--transform-origin) rounded-xl outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0")}
          >
            <SharePanel pageId={pageId} view={view} onView={setView} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Share, Publish and their sub-views, for one of this library's pages. */
export function SharePanel({ pageId, view, onView }: { pageId: string; view: View; onView(v: View): void }) {
  const [panel, setPanel] = useState<PageAccessPanel>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const loads = useRef(0);
  const load = () => {
    const n = ++loads.current;
    setError(undefined);
    api("GET /api/device-sync/page-access/:owner/:id", addressOf(pageId)).then(
      (p) => n === loads.current && setPanel(p),
      (e: Error) => n === loads.current && setError(e.message),
    );
  };
  useEffect(load, [pageId]);
  /** One change; the server answers the whole panel, which replaces what is shown. */
  const change: Change = (route, ...[body]) => {
    setBusy(true);
    setError(undefined);
    return (api(route, { ...addressOf(pageId), body } as never) as Promise<PageAccessPanel>)
      .then((p) => (setPanel(p), true), (e: Error) => (setError(e.message), false))
      .finally(() => setBusy(false));
  };

  const offline = !panel && error && /sync server/i.test(error);
  const tabs = view === "share" || view === "publish";
  return (
    <div className="flex max-h-[min(40rem,calc(100svh-5rem))] flex-col">
      {tabs ? (
        <div className="flex items-end gap-1 border-b px-3">
          <Tab active={view === "share"} onClick={() => onView("share")}>Share</Tab>
          {(!panel || panel.you.owner) && <Tab active={view === "publish"} onClick={() => onView("publish")}>Publish</Tab>}
          <button
            type="button"
            onClick={() => onView("help")}
            className="mb-1.5 ms-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CircleHelpIcon className="size-4" />
            How sharing works
          </button>
        </div>
      ) : (
        <div className="flex h-12 items-center gap-1 border-b px-2">
          <Button variant="ghost" size="icon-compact" aria-label="Back" onClick={() => onView("share")}>
            <ArrowLeftIcon />
          </Button>
          <h2 className="font-medium text-sm">{view === "advanced" ? "Advanced sharing" : "How sharing works"}</h2>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {view === "help" ? (
          <Help />
        ) : offline ? (
          <Offline />
        ) : !panel ? (
          error ? <Problem message={error} onRetry={load} /> : <Loading />
        ) : panel.page.private && view !== "advanced" ? (
          <PrivateNote panel={panel} onChanged={load} />
        ) : view === "publish" ? (
          <PublishTab pageId={pageId} title={panel.page.title} />
        ) : view === "advanced" ? (
          <Advanced panel={panel} busy={busy} change={change} />
        ) : (
          <ShareTab panel={panel} busy={busy} change={change} />
        )}
        {panel && error && view !== "help" && <p role="alert" className="mx-4 mb-3 rounded-lg bg-destructive/8 px-3 py-2 text-destructive text-sm">{error}</p>}
      </div>
      {view === "share" && panel && !panel.page.private && (
        <div className="flex items-center gap-2 border-t px-3 py-2.5">
          {panel.canManage && (
            <Button variant="ghost" size="compact" leadingIcon={Settings2Icon} onClick={() => onView("advanced")}>
              Advanced
            </Button>
          )}
          <CopyButton variant="secondary" size="compact" className="ms-auto" text={() => (panel.general.audience === "link" && !panel.general.expired && panel.general.link) || panel.pageUrl}>
            Copy link
          </CopyButton>
        </div>
      )}
    </div>
  );
}

const Tab = ({ active, onClick, children }: { active: boolean; onClick(): void; children: ReactNode }) => (
  <button
    type="button"
    role="tab"
    aria-selected={active}
    onClick={onClick}
    className={cn(
      "relative h-11 px-2 font-medium text-sm outline-none transition-colors focus-visible:text-foreground",
      active ? "text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-foreground" : "text-muted-foreground hover:text-foreground",
    )}
  >
    {children}
  </button>
);

const parseEmails = (text: string) => text.split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean);
const valid = (e: string) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e);

function ShareTab({ panel, busy, change }: { panel: PageAccessPanel; busy: boolean; change: Change }) {
  const [text, setText] = useState("");
  const roles = panel.grantable;
  const [role, setRole] = useState<ShareRole>(roles.includes("edit") ? "edit" : (roles[0] ?? "view"));
  const emails = parseEmails(text);
  const wrong = emails.find((e) => !valid(e));
  const invite = () => {
    if (!emails.length || wrong) return;
    void change("POST /api/device-sync/page-access/:owner/:id/invite", { emails, role }).then((ok) => ok && setText(""));
  };
  const people = panel.people;
  return (
    <div className="grid grid-cols-1 gap-4 px-4 pt-4 pb-3">
      {panel.canInvite ? (
        <form
          className="grid gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            invite();
          }}
        >
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Email, separated by commas"
                aria-label="Emails to invite"
                aria-invalid={!!wrong || undefined}
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/72",
                  "focus:border-ring focus:ring-[3px] focus:ring-ring/24 aria-invalid:border-destructive/40",
                  emails.length > 0 && "pe-28",
                )}
              />
              {emails.length > 0 && (
                <div className="absolute inset-y-0 end-0.5 flex items-center">
                  <RoleMenu value={role} roles={roles} onPick={setRole} trigger={<MenuButton label={ROLE_LABEL[role]} className="h-7" />} />
                </div>
              )}
            </div>
            <Button type="submit" size="compact" disabled={!emails.length || !!wrong || busy} loading={busy && emails.length > 0}>
              Invite
            </Button>
          </div>
          {wrong && <p className="text-destructive text-xs">“{wrong.length > 60 ? wrong.slice(0, 60) + "…" : wrong}” isn't an email.</p>}
        </form>
      ) : (
        <p className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-muted-foreground text-sm">
          <UsersIcon className="size-4 shrink-0" />
          You {panel.you.role === "edit" ? "can edit" : panel.you.role === "comment" ? "can comment on" : "can view"} this page. People with full access can share it.
        </p>
      )}
      {people.length > 4 && <h3 className="-mb-2 font-medium text-muted-foreground text-xs">{people.length + 1} people have access</h3>}
      <ul
        aria-label="People with access"
        className={cn(
          "-my-1 max-h-[17.5rem] overflow-y-auto overscroll-contain",
          // A long list fades at the bottom, so it reads as one that scrolls.
          people.length > 5 && "pb-3 [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]",
        )}
      >
        <OwnerRow panel={panel} />
        {people.map((p) => (
          <PersonRow
            key={p.email}
            person={p}
            panel={panel}
            busy={busy}
            onRole={(r) => void change("PATCH /api/device-sync/page-access/:owner/:id/members", { email: p.email, role: r })}
            onRemove={() => void change("PATCH /api/device-sync/page-access/:owner/:id/members", { email: p.email, role: "remove" })}
            onInherit={() => void change("PATCH /api/device-sync/page-access/:owner/:id/members", { email: p.email, role: "inherit" })}
          />
        ))}
      </ul>
      <section className="grid grid-cols-1 gap-2">
        <h3 className="font-medium text-muted-foreground text-xs">General access</h3>
        <GeneralAccess panel={panel} busy={busy} onChange={(body) => void change("PATCH /api/device-sync/page-access/:owner/:id/general", body)} />
      </section>
    </div>
  );
}

function Advanced({ panel, busy, change }: { panel: PageAccessPanel; busy: boolean; change: Change }) {
  const g = panel.general;
  const ownLink = g.audience === "link" && !g.inheritedFrom;
  return (
    <div className="grid grid-cols-1 gap-5 px-4 py-4">
      <Group title="Who can share">
        <div className="-mx-4">
          <Switch
            label={
              <span className="grid gap-0.5 text-start">
                <span className="text-sm">Editors can share</span>
                <span className="text-muted-foreground text-xs">
                  People who can edit can invite others to view or edit.
                  {panel.editorsCanShare.inheritedFrom && ` Set on ${pageName(panel.editorsCanShare.inheritedFrom)}.`}
                </span>
              </span>
            }
            checked={panel.editorsCanShare.value}
            disabled={busy}
            onToggle={() => void change("PATCH /api/device-sync/page-access/:owner/:id/settings", { editorsCanShare: !panel.editorsCanShare.value })}
            className="min-h-14 flex-row-reverse justify-between px-4 hover:bg-hover"
          />
        </div>
      </Group>
      <Group title="Link">
        {g.audience !== "link" ? (
          <p className="text-muted-foreground text-sm">Set general access to “Anyone with the link” to get a link.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2">
            <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1 ps-3 pe-1">
              <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={g.link}>{g.link}</span>
              <CopyButton variant="ghost" size="xs" text={() => g.link ?? ""}>Copy</CopyButton>
            </div>
            {ownLink ? (
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1 text-muted-foreground text-xs leading-snug">Resetting makes a new address. Anyone using the old one loses access.</p>
                <Button variant="secondary" size="compact" disabled={busy} onClick={() => void change("POST /api/device-sync/page-access/:owner/:id/reset-link")}>
                  Reset link
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground text-xs leading-snug">This link is set on {pageName(g.inheritedFrom)}. Reset it there.</p>
            )}
          </div>
        )}
      </Group>
      <Group title="Pages inside with their own access">
        {panel.overrides.length ? (
          <ul className="-mx-2 grid">
            {panel.overrides.map((o) => (
              <li key={o.page.id} className="flex min-h-10 items-center gap-2 rounded-md px-2 hover:bg-hover">
                <CornerDownRightIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{pageName(o.page)}</span>
                  <span className="block truncate text-muted-foreground text-xs">
                    {[o.people && `${o.people} ${o.people === 1 ? "person" : "people"} set here`, o.general && "Own general access"].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Button variant="ghost" size="xs" disabled={busy} onClick={() => void change("POST /api/device-sync/page-access/:owner/:id/restore", { page: o.page.id })}>
                  Follow this page
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">Every page inside follows this page's sharing.</p>
        )}
      </Group>
    </div>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="grid grid-cols-1 gap-2">
    <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
    {children}
  </section>
);

function Help() {
  const rows: [ReactNode, string, string][] = [
    [<UsersIcon />, "Invite people", "Add people by email. They open the page when they sign in to this server with that email."],
    [<CornerDownRightIcon />, "Pages inside come along", "Sharing a page shares the pages inside it. Change access on a page inside to override it there."],
    [<GlobeIcon />, "Links", "“Anyone with the link” opens the page to whoever has the address. Set it to expire, or reset it to cut off the old address."],
    [<LockIcon />, "Private stays private", "Private pages, and everything in a private folder, are never shared or published."],
  ];
  return (
    <ul className="grid gap-4 px-4 py-4">
      {rows.map(([icon, title, text]) => (
        <li key={title} className="flex gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&>svg]:size-4">{icon}</span>
          <span className="grid gap-0.5">
            <span className="font-medium text-sm">{title}</span>
            <span className="text-muted-foreground text-sm leading-snug">{text}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Offline() {
  return (
    <div className="grid justify-items-center gap-2 px-6 py-8 text-center">
      <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
        <CloudOffIcon className="size-5" />
      </span>
      <p className="font-medium text-sm">Sharing needs a sync server</p>
      <p className="max-w-80 text-muted-foreground text-sm">Pages are shared from your sync server, so people can open them while this computer is off.</p>
      <Button size="compact" className="mt-2" onClick={() => dispatchEvent(new CustomEvent("bookmarkest:settings", { detail: "devices" }))}>
        Set up sync
      </Button>
    </div>
  );
}

const Problem = ({ message, onRetry }: { message: string; onRetry(): void }) => (
  <div className="grid justify-items-center gap-3 px-6 py-8 text-center">
    <p className="text-muted-foreground text-sm">{message}</p>
    <Button variant="secondary" size="compact" onClick={onRetry}>Try again</Button>
  </div>
);

function Loading() {
  return (
    <div aria-busy className="grid gap-4 px-4 py-4">
      <div className="h-8 animate-pulse rounded-lg bg-muted" />
      {[0, 1].map((i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="size-8 animate-pulse rounded-full bg-muted" />
          <div className="h-4 flex-1 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

function PrivateNote({ panel, onChanged }: { panel: PageAccessPanel; onChanged(): void }) {
  const own = !panel.page.privateFrom || panel.page.privateFrom.id === panel.page.id;
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid justify-items-center gap-2 px-6 py-8 text-center">
      <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
        <LockIcon className="size-5" />
      </span>
      <p className="font-medium text-sm">{own ? "This page is private" : "This page is in a private folder"}</p>
      <p className="max-w-80 text-muted-foreground text-sm">
        {own ? "Private pages can't be shared or published." : `${pageName(panel.page.privateFrom)} is private, so nothing inside it can be shared or published.`}
      </p>
      {own && panel.you.owner && (
        <Button
          size="compact"
          className="mt-2"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void api("PATCH /api/pages/:id", { id: panel.page.id, body: { private: false } }).then(onChanged).finally(() => setBusy(false));
          }}
        >
          Make it shareable
        </Button>
      )}
    </div>
  );
}
