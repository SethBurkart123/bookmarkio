import { ExternalLinkIcon, GlobeIcon, NotebookPenIcon, Share2Icon } from "lucide-react";
import { useEffect, useState, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { CollectionShare, ShareInput, ShareOptions } from "../src/contracts.ts";
import { api } from "./api.ts";
import { SwitchRow } from "./controls.tsx";
import { CopyButton } from "./integrations.tsx";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/fluid/button";
import { Card } from "@/components/fluid/card";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/fluid/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/fluid/dialog";
import { Input } from "@/components/fluid/input";
import { MenuItem } from "@/components/fluid/menu-item";
import { Textarea } from "@/components/fluid/textarea";

/** What to share, as POST /shares takes it; count is how many bookmarks it holds. */
export type ShareRequest = { target: ShareInput; name: string; count?: number };

const same = (s: CollectionShare, t: ShareInput) =>
  "targetId" in t ? s.kind === t.kind && s.targetId === t.targetId : s.kind === "source" && s.plugin === t.plugin && s.collection === t.collection;
const optionsOf = ({ title, description, slug, includeNotes, subpages, indexing }: CollectionShare): Required<ShareOptions> => ({ title, description, slug, includeNotes, subpages, indexing });
const BLANK: Required<ShareOptions> = { title: "", description: "", slug: "", includeNotes: false, subpages: false, indexing: false };
export const targetOf = (s: CollectionShare): ShareInput => (s.kind === "source" ? { kind: "source", plugin: s.plugin, collection: s.collection } : { kind: s.kind, targetId: s.targetId });

/** Share… for a source collection, a tag or a note page: what goes public, its page details, and the switch that publishes or revokes it. */
export function ShareDialog({ request, onClose }: { request?: ShareRequest; onClose(): void }) {
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg">{request && <ShareForm {...request} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ShareForm({ target, name, count, onClose }: ShareRequest & { onClose(): void }) {
  const [share, setShare] = useState<CollectionShare | null>(); // undefined while loading, null when not shared
  const [form, setForm] = useState(BLANK);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const settle = (s: CollectionShare | null) => {
    setShare(s);
    if (s) setForm(optionsOf(s));
  };
  useEffect(() => void api("GET /api/device-sync/shares").then((all) => settle(all.find((s) => same(s, target)) ?? null), (e: Error) => setError(e.message)), []);
  const run = (request: Promise<CollectionShare | null>) => {
    setBusy(true);
    setError(undefined);
    request.then(settle, (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  const toggle = () =>
    run(share ? api("DELETE /api/device-sync/shares/:id", { id: share.id }).then(() => null) : api("POST /api/device-sync/shares", { body: { ...target, ...form } }));
  const dirty = share && (Object.keys(BLANK) as (keyof ShareOptions)[]).some((k) => form[k] !== share[k]);
  const set = <K extends keyof ShareOptions>(key: K, value: Required<ShareOptions>[K]) => setForm({ ...form, [key]: value });

  const header = (
    <DialogHeader>
      <DialogTitle>Share “{name}”</DialogTitle>
      <DialogDescription>Anyone with the link can see it, without signing in.</DialogDescription>
    </DialogHeader>
  );
  // The shares could not be read (no sync server yet): nothing below would work, so say why and where to fix it.
  if (share === undefined && error)
    return (
      <>
        {header}
        <Alert variant="info">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
        <DialogFooter>
          <Button size="compact" onClick={() => (onClose(), dispatchEvent(new CustomEvent("bookmarkest:settings", { detail: "devices" })))}>Open Devices</Button>
        </DialogFooter>
      </>
    );

  const page = target.kind === "page";
  const what = page ? "This page and the bookmarks it embeds" : `${count ?? "All"} ${count === 1 ? "bookmark" : "bookmarks"}, with titles, links, previews and excerpts`;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (share) run(api("PATCH /api/device-sync/shares/:id", { id: share.id, body: form }));
      }}
    >
      {header}
      <div className="grid gap-4">
        <Card className="divide-y overflow-hidden rounded-xl border pb-0">
          <SwitchRow icon={<GlobeIcon />} label="Public link" checked={!!share} disabled={share === undefined || busy} onToggle={toggle} />
          {share && (
            <div className="flex items-center gap-2 px-4 py-2">
              <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">{share.url}</span>
              <CopyButton size="compact" variant="ghost" text={() => share.url}>Copy</CopyButton>
              <Button size="compact" variant="ghost" leadingIcon={ExternalLinkIcon} render={<a href={share.url} target="_blank" rel="noreferrer" />}>Open</Button>
            </div>
          )}
          <SwitchRow icon={<NotebookPenIcon />} label="Include my bookmark notes" checked={form.includeNotes} disabled={busy} onToggle={() => set("includeNotes", !form.includeNotes)} />
        </Card>
        <p className="text-muted-foreground text-sm">
          {what} will be public. Bookmark notes are {form.includeNotes ? "included" : "left out"}
          {page && "; private pages stay hidden"}.
        </p>
        <Field label="Title">
          <Input value={form.title} placeholder={name} maxLength={256} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Description">
          <Textarea value={form.description} placeholder="A line about what this is" maxLength={2048} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <Field label="Address">
          <Input value={form.slug} placeholder="random" pattern="[a-z0-9]+(-[a-z0-9]+)*" title="Lowercase letters, numbers and hyphens" maxLength={80} onChange={(e) => set("slug", e.target.value.toLowerCase())} />
        </Field>
        {error && (
          <Alert variant="error">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
      </div>
      <DialogFooter>
        {share ? (
          <Button type="submit" size="compact" loading={busy} disabled={!dirty || busy}>Save</Button>
        ) : (
          <Button type="button" size="compact" loading={busy} disabled={share === undefined || busy} onClick={toggle}>Publish</Button>
        )}
      </DialogFooter>
    </form>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid gap-1.5 text-sm">
    <span className="font-medium">{label}</span>
    {children}
  </label>
);

/** Right-click a source collection to share it. */
export function ShareMenu({ children, ...request }: ShareRequest & { children: ReactElement<HTMLAttributes<HTMLElement>> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger render={children} />
        <ContextMenuContent>
          <MenuItem index={0} icon={Share2Icon} label="Share…" onSelect={() => setOpen(true)} />
        </ContextMenuContent>
      </ContextMenu>
      <ShareDialog request={open ? request : undefined} onClose={() => setOpen(false)} />
    </>
  );
}
