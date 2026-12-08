import { DownloadIcon, HardDriveIcon, PackageIcon, PowerIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { accountName, type Account, type Api, type MediaPolicy } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { Confirm, ConfirmPopup, MediaControls, Pane, Section, SettingRow } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import type { Plugin } from "./integrations.tsx";
import { AlertDialog, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { Skeleton } from "@/components/ui/skeleton";

const KEPT = "Posts stay in your library and show their media from the original site.";

export function Storage({ accounts, plugins }: { accounts: Account[]; plugins: Plugin[] }) {
  const [policy, setPolicy] = useState<MediaPolicy>();
  const [usage, setUsage] = useState<Api["GET /api/media/usage"]["out"]>();
  const [stopped, setStopped] = useState(false);

  const loadUsage = () => api("GET /api/media/usage").then(setUsage);
  const deleteMedia = (account?: string) => api("DELETE /api/media", { query: { account } }).then(loadUsage);
  useEffect(() => {
    api("GET /api/media/policy").then(setPolicy);
    loadUsage();
  }, []);
  const used = Object.entries(usage?.accounts ?? {}).sort(([, a], [, b]) => b - a);
  const pluginOf = (account: string) => {
    const id = accounts.find((a) => a.id === account)?.plugin ?? account;
    return plugins.find((p) => p.id === id) ?? { id, name: id };
  };
  // An account is named by its platform unless that platform has several.
  const nameOf = (account: string) => {
    const plugin = pluginOf(account);
    const a = accounts.find((a) => a.id === account);
    return a && accounts.filter((x) => x.plugin === plugin.id).length > 1 ? accountName(a, plugin.name) : plugin.name;
  };

  if (stopped) return <p className="m-auto text-muted-foreground text-sm">Server stopped. You can close this window.</p>;
  return (
    <Pane icon={<HardDriveIcon />} title="Storage" meta={<p className="reveal-swap text-muted-foreground text-sm tabular-nums">
      <Skeleton className="h-5 w-24" />
      {usage && <span>{bytes(usage.total)} of media</span>}
    </p>}>
      <Section title="Media">
        <div className="reveal-swap">
          <Skeleton className="h-60 rounded-2xl" />
          {policy && (
            <div className="divide-y">
              <MediaControls policy={policy} onChange={(p) => api("PUT /api/media/policy", { body: p }).then(setPolicy)} />
            </div>
          )}
        </div>
      </Section>

      {usage && usage.total > 0 && (
        <Section
          title="Disk usage"
          action={used.length > 1 && <Confirm label="Delete all" question={`Delete all ${bytes(usage.total)} of saved media?`} description={`Removes the files of every account. ${KEPT}`} onConfirm={() => deleteMedia()} />}
        >
          {used.map(([account, n]) => (
            <SettingRow key={account} icon={<PlatformIcon plugin={pluginOf(account)} />} label={<span className="font-medium">{nameOf(account)}</span>} className="pe-2">
              <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted max-sm:hidden">
                <span className="block h-full rounded-full bg-brand/70" style={{ width: `${(n / usage.total) * 100}%` }} />
              </span>
              <span className="w-16 text-end text-muted-foreground text-sm tabular-nums">{bytes(n)}</span>
              <Confirm label={`Delete ${nameOf(account)} media`} question={`Delete ${bytes(n)} of media from ${nameOf(account)}?`} description={KEPT} onConfirm={() => deleteMedia(account)} />
            </SettingRow>
          ))}
        </Section>
      )}

      <Section title="Library">
        <SettingRow icon={<PackageIcon />} label="Posts, tags, collections and notes">
          <Button variant="tertiary" size="compact" leadingIcon={DownloadIcon} render={<a href="/api/export" download />}>
            Export
          </Button>
        </SettingRow>
      </Section>

      <AlertDialog>
        <AlertDialogTrigger render={<Button variant="ghost" size="compact" className="justify-self-start text-muted-foreground" leadingIcon={PowerIcon} />}>Stop server</AlertDialogTrigger>
        <ConfirmPopup question="Stop the server?">
          <Button variant="destructive" onClick={() => api("POST /api/shutdown").then(() => setStopped(true))}>
            Stop server
          </Button>
        </ConfirmPopup>
      </AlertDialog>
    </Pane>
  );
}
