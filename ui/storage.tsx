import { useEffect, useState } from "react";
import type { Api, MediaPolicy } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { Confirm, MediaControls, PageHeader, SettingRow } from "./controls.tsx";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

const KEPT = "Posts stay in your library and show their media from the original site.";

export function Storage() {
  const [policy, setPolicy] = useState<MediaPolicy>();
  const [usage, setUsage] = useState<Api["GET /api/media/usage"]["out"]>();
  const [stopped, setStopped] = useState(false);

  const loadUsage = () => api("GET /api/media/usage").then(setUsage);
  const deleteMedia = (account?: string) => api("DELETE /api/media", { query: { account } }).then(loadUsage);
  useEffect(() => {
    api("GET /api/media/policy").then(setPolicy);
    loadUsage();
  }, []);
  const accounts = Object.entries(usage?.accounts ?? {}).sort(([, a], [, b]) => b - a);

  return (
    <>
      <PageHeader>
        <h1 className="font-semibold text-sm">Storage</h1>
      </PageHeader>
      {stopped ? (
        <p className="m-auto p-6 text-muted-foreground text-sm">Server stopped. You can close this window.</p>
      ) : (
        <div className="flex w-full max-w-180 flex-1 flex-col gap-6 px-6 py-4">
          {policy && <MediaControls policy={policy} onChange={(p) => api("PUT /api/media/policy", { body: p }).then(setPolicy)} />}

          <section className="divide-y border-t">
            <SettingRow label="Disk usage">
              <span className="text-sm tabular-nums">
                {usage ? bytes(usage.total) : <Skeleton className="h-4 w-14 transition-opacity delay-200 duration-0 starting:opacity-0" />}
              </span>
              {usage && usage.total > 0 && (
                <Confirm label="Delete" question={`Delete all ${bytes(usage.total)} of saved media?`} description={`Removes the files of every account. ${KEPT}`} onConfirm={() => deleteMedia()} />
              )}
            </SettingRow>
            {accounts.length > 1 && (
              <ul className="ml-6 divide-y text-sm">
                {accounts.map(([account, n]) => (
                  <li key={account} className="flex min-h-12 items-center gap-4 py-2">
                    <span className="min-w-0 flex-1 truncate">{account}</span>
                    <span className="text-muted-foreground tabular-nums">{bytes(n)}</span>
                    <Confirm label="Delete" question={`Delete ${bytes(n)} of media from ${account}?`} description={KEPT} onConfirm={() => deleteMedia(account)} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Button variant="ghost" size="sm" className="mt-auto -ms-2.5 self-start text-muted-foreground" onClick={() => api("POST /api/shutdown").then(() => setStopped(true))}>
            Stop server
          </Button>
        </div>
      )}
    </>
  );
}
