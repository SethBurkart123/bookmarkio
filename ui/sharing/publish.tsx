import { ExternalLinkIcon, SearchIcon, FilesIcon, NotebookPenIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { CollectionShare, ShareOptions } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { CopyButton } from "../integrations.tsx";
import { Button } from "@/components/fluid/button";
import { Switch } from "@/components/fluid/switch";
import { cn } from "@/lib/utils";

type Form = Required<ShareOptions>;
const formOf = ({ title, description, slug, includeNotes, subpages, indexing }: CollectionShare): Form => ({ title, description, slug, includeNotes, subpages, indexing });

/** Publish: a read-only copy of the page on the web, at an address anyone can open. */
export function PublishTab({ pageId, title }: { pageId: string; title: string }) {
  const [share, setShare] = useState<CollectionShare | null>(); // undefined while loading, null when not published
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const settle = (s: CollectionShare | null) => {
    setShare(s);
    setForm(s ? formOf(s) : undefined);
  };
  useEffect(() => {
    void api("GET /api/device-sync/shares").then((all) => settle(all.find((s) => s.kind === "page" && s.targetId === pageId) ?? null), (e: Error) => setError(e.message));
  }, [pageId]);
  const run = (p: Promise<CollectionShare | null>) => {
    setBusy(true);
    setError(undefined);
    return p.then(settle, (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  const save = (patch: Partial<Form>) => share && run(api("PATCH /api/device-sync/shares/:id", { id: share.id, body: patch }));

  if (share === undefined)
    return error ? <p className="px-4 py-6 text-center text-muted-foreground text-sm">{error}</p> : <div aria-busy className="m-4 h-40 animate-pulse rounded-xl bg-muted" />;

  if (!share)
    return (
      <div className="grid grid-cols-1 gap-4 px-4 py-4">
        <SitePreview title={title} />
        <div className="grid gap-1">
          <p className="font-medium text-sm">Publish to the web</p>
          <p className="text-muted-foreground text-sm leading-snug">Put a read-only copy of this page on your sync server. Anyone with the address can read it without signing in, and it updates as you write.</p>
        </div>
        {error && <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-destructive text-sm">{error}</p>}
        <Button className="w-full" loading={busy} onClick={() => void run(api("POST /api/device-sync/shares", { body: { kind: "page", targetId: pageId } }))}>
          Publish
        </Button>
      </div>
    );

  const dirty = form && (["title", "description", "slug"] as const).some((k) => form[k] !== share[k]);
  return (
    <div className="grid grid-cols-1 gap-4 px-4 py-4">
      <div className="grid grid-cols-1 gap-2">
        <div className="flex items-center gap-2">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-40 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
          </span>
          <p className="font-medium text-sm">Live on the web</p>
          <Button variant="ghost" size="xs" className="ms-auto" leadingIcon={ExternalLinkIcon} render={<a href={share.url} target="_blank" rel="noreferrer" />}>
            View site
          </Button>
        </div>
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1 ps-3 pe-1">
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={share.url}>{share.url}</span>
          <CopyButton variant="ghost" size="xs" text={() => share.url}>Copy</CopyButton>
        </div>
      </div>
      <div className="-mx-4 grid grid-cols-1">
        <Toggle icon={<FilesIcon />} label="Include pages inside" help="Pages inside this one are published too, except private ones." checked={share.subpages} busy={busy} onToggle={() => void save({ subpages: !share.subpages })} />
        <Toggle icon={<SearchIcon />} label="Search engines can find it" help="Otherwise it's left out of search results." checked={share.indexing} busy={busy} onToggle={() => void save({ indexing: !share.indexing })} />
        <Toggle icon={<NotebookPenIcon />} label="Include bookmark notes" help="Your notes on the bookmarks this page shows." checked={share.includeNotes} busy={busy} onToggle={() => void save({ includeNotes: !share.includeNotes })} />
      </div>
      {form && (
        <form
          className="grid grid-cols-1 gap-3 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) void save({ title: form.title, description: form.description, slug: form.slug });
          }}
        >
          <h3 className="font-medium text-muted-foreground text-xs">Site details</h3>
          <Field label="Address">
            <div className="flex h-8 min-w-0 items-center rounded-lg border border-input bg-background text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/24">
              <span className="max-w-2/5 shrink truncate ps-2.5 text-muted-foreground" title={share.url.replace(/[^/]*$/, "")}>{share.url.replace(/^https?:\/\//, "").replace(/[^/]*$/, "")}</span>
              <input
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })}
                placeholder={share.id.slice(0, 10) + "…"}
                maxLength={80}
                aria-label="Address"
                className="h-full min-w-0 flex-1 bg-transparent pe-2.5 outline-none placeholder:text-muted-foreground/60"
              />
            </div>
          </Field>
          <Field label="Title">
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder={title || "Untitled"} maxLength={256} className={field} />
          </Field>
          <Field label="Description">
            <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="A line for link previews" maxLength={2048} rows={2} className={cn(field, "h-auto resize-none py-1.5")} />
          </Field>
          {error && <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-destructive text-sm">{error}</p>}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              className="-ms-2.5 text-destructive"
              disabled={busy}
              onClick={() => void run(api("DELETE /api/device-sync/shares/:id", { id: share.id }).then(() => null))}
            >
              Unpublish
            </Button>
            {dirty && (
              <>
                <Button type="button" variant="ghost" size="compact" className="ms-auto" onClick={() => setForm(formOf(share))}>Cancel</Button>
                <Button type="submit" size="compact" loading={busy}>Save</Button>
              </>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

const field = "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring focus:ring-[3px] focus:ring-ring/24";
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid gap-1 text-sm">
    <span className="text-muted-foreground text-xs">{label}</span>
    {children}
  </label>
);

function Toggle({ icon, label, help, checked, busy, onToggle }: { icon: ReactNode; label: string; help: string; checked: boolean; busy: boolean; onToggle(): void }) {
  return (
    <div className="relative [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:start-4 [&>svg]:top-1/2 [&>svg]:z-20 [&>svg]:size-4 [&>svg]:-translate-y-1/2 [&>svg]:text-muted-foreground">
      {icon}
      <Switch
        label={
          <span className="grid gap-0.5 text-start">
            <span className="text-sm">{label}</span>
            <span className="text-muted-foreground text-xs">{help}</span>
          </span>
        }
        checked={checked}
        disabled={busy}
        onToggle={onToggle}
        className="min-h-14 flex-row-reverse justify-between px-4 ps-11 hover:bg-hover"
      />
    </div>
  );
}

/** A small drawing of the published page, so the choice reads as "a website" before anything is made. */
function SitePreview({ title }: { title: string }) {
  return (
    <div aria-hidden className="overflow-hidden rounded-xl border bg-muted/50">
      <div className="flex items-center gap-1.5 border-b bg-background/60 px-3 py-2">
        <span className="size-2 rounded-full bg-muted-foreground/25" />
        <span className="size-2 rounded-full bg-muted-foreground/25" />
        <span className="size-2 rounded-full bg-muted-foreground/25" />
        <span className="ms-2 h-4 flex-1 rounded-full bg-muted" />
      </div>
      <div className="grid gap-2 px-6 py-5">
        <p className="truncate font-bold text-lg">{title || "Untitled"}</p>
        <span className="h-2 w-11/12 rounded-full bg-muted-foreground/15" />
        <span className="h-2 w-4/5 rounded-full bg-muted-foreground/15" />
        <span className="h-2 w-3/5 rounded-full bg-muted-foreground/15" />
      </div>
    </div>
  );
}
