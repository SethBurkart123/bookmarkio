import { BotIcon, KeyRoundIcon, PlusIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { allows, type Connection, type Grant, type PageSummary } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, ConfirmPopup, Pane, Section, SettingRow, SwitchRow } from "./controls.tsx";
import { CopyButton } from "./integrations.tsx";
import { pageTitle, usePages } from "./notes/pages.ts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { Checkbox } from "@/components/fluid/checkbox";
import { Input } from "@/components/fluid/input";
import { Empty, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Tooltip } from "@/components/fluid/tooltip";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { toastManager } from "@/components/ui/toast";

const off = { read: false, create: false, edit: false };
const grant = (bookmarks: Partial<typeof off>, notes: Partial<typeof off>): Grant => ({ bookmarks: { ...off, ...bookmarks }, notes: { ...off, delete: false, ...notes }, admin: false });
const PRESETS = { "Read only": grant({ read: true }, { read: true }), "Read and save": grant({ read: true, create: true }, { read: true, create: true }) };
type Preset = keyof typeof PRESETS;
const BOOKMARKS = [["read", "Read"], ["create", "Save new"], ["edit", "Edit tags and notes"]] as const;
const NOTES = [["read", "Read"], ["create", "Create"], ["edit", "Edit"], ["delete", "Delete"]] as const;
type Op = (typeof NOTES)[number][0];
const flags = (g: Grant) => JSON.stringify([BOOKMARKS.map(([k]) => g.bookmarks[k]), NOTES.map(([k]) => g.notes[k]), g.admin]);
const presetOf = (g: Grant) => (Object.keys(PRESETS) as Preset[]).find((p) => flags(PRESETS[p]) === flags(g));

/** One line of what a connection may do; notes operations with the same scope read as one clause, like "read; create, edit in Inbox". */
function summary(g: Grant, pages: PageSummary[]) {
  if (g.admin) return "Admin";
  const preset = presetOf(g);
  if (preset) return preset;
  const books = BOOKMARKS.filter(([k]) => g.bookmarks[k]).map(([, label]) => label.toLowerCase());
  const groups = Map.groupBy(NOTES.filter(([k]) => allows(g.notes[k])), ([k]) => JSON.stringify(g.notes[k]));
  const notes = [...groups.values()].map((ops) => {
    const scope = g.notes[ops[0]![0]];
    const one = Array.isArray(scope) && scope.length === 1 && pages.find((p) => p.id === scope[0]);
    const where = scope === true ? "" : one ? ` in ${pageTitle(one)}` : ` in ${(scope as string[]).length} pages`;
    return ops.map(([, label]) => label.toLowerCase()).join(", ") + where;
  });
  return [books.length && `Bookmarks: ${books.join(", ")}`, notes.length && `Notes: ${notes.join("; ")}`].filter(Boolean).join(". ") || "No access";
}

const fail = (e: Error) => void toastManager.add({ type: "error", title: e.message });

export function Connections() {
  const [list, setList] = useState<Connection[]>();
  const [editing, setEditing] = useState<Connection | "new">();
  const [shown, setShown] = useState<{ name: string; secret: string }>(); // a key the server just made, shown this once
  const pages = usePages() ?? [];
  const load = () => api("GET /api/connections").then(setList, fail);
  useEffect(() => void load(), []);

  const reveal = ({ connection, key }: { connection: Connection; key: string }) => {
    setShown({ name: connection.name, secret: key });
    setEditing(undefined);
    return load();
  };

  if (editing)
    return (
      <Editor
        connection={editing === "new" ? undefined : editing}
        onCancel={() => setEditing(undefined)}
        onSave={(body) =>
          editing === "new"
            ? api("POST /api/connections", { body }).then(reveal)
            : api("PATCH /api/connections/:id", { id: editing.id, body }).then(() => {
                setEditing(undefined);
                return load();
              })
        }
      />
    );

  return (
    <Pane icon={<BotIcon />} title="AI connections" actions={<Button size="compact" leadingIcon={PlusIcon} onClick={() => setEditing("new")}>New connection</Button>}>
      {shown && <Key {...shown} onDone={() => setShown(undefined)} />}
      {list?.length === 0 && !shown && (
        <Empty>
          <EmptyMedia variant="icon">
            <KeyRoundIcon />
          </EmptyMedia>
          <EmptyTitle>Give each AI app its own key</EmptyTitle>
        </Empty>
      )}
      {!!list?.length && (
        <Section title="Connections">
          {list.map((c) => (
            <SettingRow
              key={c.id}
              label={
                <button type="button" className="grid w-full text-start" onClick={() => setEditing(c)}>
                  <span className="truncate font-medium">{c.name}</span>
                  <span className="truncate text-muted-foreground text-xs">{summary(c.grant, pages)}</span>
                </button>
              }
            >
              <span className="text-muted-foreground text-xs max-sm:hidden">{c.lastUsedAt ? `Used ${ago(c.lastUsedAt)}` : "Never used"}</span>
              <Rotate connection={c} onRotated={reveal} />
              <Confirm label={`Revoke ${c.name}`} question={`Revoke ${c.name}?`} description="Its key stops working now." onConfirm={() => api("DELETE /api/connections/:id", { id: c.id }).then(load, fail)} />
            </SettingRow>
          ))}
        </Section>
      )}
    </Pane>
  );
}

function Rotate({ connection, onRotated }: { connection: Connection; onRotated(out: { connection: Connection; key: string }): void }) {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <Tooltip content="New key">
        <AlertDialogTrigger render={<Button variant="ghost" size="icon-compact" aria-label={`New key for ${connection.name}`} />}>
          <RefreshCwIcon />
        </AlertDialogTrigger>
      </Tooltip>
      <ConfirmPopup question={`Replace the key of ${connection.name}?`} description="The current key stops working now.">
        <Button onClick={() => api("POST /api/connections/:id/rotate", { id: connection.id }).then(onRotated, fail).finally(() => setOpen(false))}>New key</Button>
      </ConfirmPopup>
    </AlertDialog>
  );
}

/** The key, once: copied alone or inside an MCP client's server entry. */
function Key({ name, secret, onDone }: { name: string; secret: string; onDone(): void }) {
  const config = () => JSON.stringify({ mcpServers: { bookmarkest: { type: "http", url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2);
  return (
    <Alert variant="success">
      <KeyRoundIcon />
      <AlertTitle>Key for {name}</AlertTitle>
      <AlertDescription className="grid gap-3">
        <code className="block select-all break-all rounded-md bg-muted px-2 py-1.5 font-mono text-foreground text-xs">{secret}</code>
        <span>Shown only now.</span>
        <div className="flex flex-wrap gap-2">
          <CopyButton size="compact" text={config}>Copy config</CopyButton>
          <CopyButton size="compact" variant="secondary" text={() => secret}>Copy key</CopyButton>
          <Button size="compact" variant="ghost" onClick={onDone}>Done</Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function Editor({ connection, onSave, onCancel }: { connection?: Connection; onSave(body: { name: string; grant: Grant }): Promise<unknown>; onCancel(): void }) {
  const [name, setName] = useState(connection?.name ?? "");
  const [g, setGrant] = useState<Grant>(connection?.grant ?? PRESETS["Read only"]);
  const [custom, setCustom] = useState(!presetOf(g) && !g.admin);
  const [busy, setBusy] = useState(false);
  const pages = usePages() ?? [];

  const set = (key: keyof Grant["bookmarks"]) => setGrant({ ...g, bookmarks: { ...g.bookmarks, [key]: !g.bookmarks[key] } });
  const save = () => {
    setBusy(true);
    onSave({ name: name.trim(), grant: g }).catch(fail).finally(() => setBusy(false));
  };

  return (
    <Pane
      icon={<BotIcon />}
      title={connection ? connection.name : "New connection"}
      actions={
        <>
          <Button size="compact" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button size="compact" loading={busy} disabled={!name.trim()} onClick={save}>{connection ? "Save" : "Create key"}</Button>
        </>
      }
    >
      <Input aria-label="Name" placeholder="Name, like Claude Desktop" value={name} autoFocus={!connection} onChange={(e) => setName(e.target.value)} />

      <SegmentedControl role="group" aria-label="Access" className="w-full *:flex-1" aria-disabled={g.admin}>
        {(Object.keys(PRESETS) as Preset[]).map((p) => (
          <SegmentedControlItem key={p} disabled={g.admin} data-pressed={!custom && presetOf(g) === p ? "" : undefined} onClick={() => {
              setCustom(false);
              setGrant(PRESETS[p]);
            }}>
            {p}
          </SegmentedControlItem>
        ))}
        <SegmentedControlItem disabled={g.admin} data-pressed={custom ? "" : undefined} onClick={() => setCustom(true)}>
          Custom
        </SegmentedControlItem>
      </SegmentedControl>

      {custom && !g.admin && (
        <>
          <Section title="Bookmarks">
            {BOOKMARKS.map(([key, label]) => <SwitchRow key={key} label={label} checked={g.bookmarks[key]} onToggle={() => set(key)} />)}
          </Section>
          <Section title="Notes">
            <Scopes pages={pages} notes={g.notes} onChange={(notes) => setGrant({ ...g, notes })} />
          </Section>
        </>
      )}

      <Section title="Admin">
        <SwitchRow icon={<ShieldAlertIcon />} label="Everything, plugin code included" checked={g.admin} onToggle={() => setGrant({ ...g, admin: !g.admin })} />
      </Section>
      {g.admin && (
        <Alert variant="warning">
          <ShieldAlertIcon />
          <AlertTitle>Admin can run code on this computer</AlertTitle>
          <AlertDescription>It can write plugins, use your signed-in browsers and read local files, private pages included.</AlertDescription>
        </Alert>
      )}
    </Pane>
  );
}

/**
 * Where each notes operation applies: every page, or chosen pages and everything under them, so one connection can read
 * all notes and write only in an inbox. Private pages are never shown to a connection, so they are not offered.
 */
function Scopes({ pages, notes, onChange }: { pages: PageSummary[]; notes: Grant["notes"]; onChange(notes: Grant["notes"]): void }) {
  const children = Map.groupBy(pages.toSorted((a, b) => a.position - b.position), (p) => p.parentId);
  const rows: { p: PageSummary; above: string[] }[] = [];
  const walk = (parentId: string | undefined, above: string[]) => {
    for (const p of children.get(parentId) ?? []) {
      if (p.private) continue;
      rows.push({ p, above });
      walk(p.id, [...above, p.id]);
    }
  };
  walk(undefined, []);

  const chosen = (op: Op) => (Array.isArray(notes[op]) ? (notes[op] as string[]) : []);
  // An empty list is stored as false, so a connection with no pages chosen reads as having no access.
  const set = (op: Op, scope: boolean | string[]) => onChange({ ...notes, [op]: Array.isArray(scope) && !scope.length ? false : scope });
  const toggle = (op: Op, id: string) => set(op, chosen(op).includes(id) ? chosen(op).filter((c) => c !== id) : [...chosen(op), id]);
  const cell = "flex justify-center";

  return (
    <div className="grid max-h-80 grid-cols-[minmax(0,1fr)_repeat(4,3.5rem)] items-center overflow-y-auto pb-1 text-sm">
      <span className="sticky top-0 z-10 h-9 bg-card" />
      {NOTES.map(([op, label]) => (
        <span key={op} className="sticky top-0 z-10 flex h-9 items-center justify-center bg-card text-muted-foreground text-xs">{label}</span>
      ))}
      <span className="flex h-9 items-center px-4 font-medium">All pages</span>
      {NOTES.map(([op, label]) => (
        <span key={op} className={cell}>
          <Checkbox aria-label={`${label} all pages`} checked={notes[op] === true} onCheckedChange={(on) => set(op, on)} />
        </span>
      ))}
      {rows.map(({ p, above }) => (
        <div key={p.id} className="contents">
          <span className="flex h-9 items-center truncate pe-2" style={{ paddingInlineStart: 16 + (above.length + 1) * 16 }}>
            <span className="truncate">{pageTitle(p)}</span>
          </span>
          {NOTES.map(([op, label]) => {
            const inherited = notes[op] === true || above.some((id) => chosen(op).includes(id));
            return (
              <span key={op} className={cell}>
                <Checkbox aria-label={`${label} ${pageTitle(p)}`} checked={inherited || chosen(op).includes(p.id)} disabled={inherited} onCheckedChange={() => toggle(op, p.id)} />
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}
