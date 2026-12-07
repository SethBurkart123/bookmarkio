import { useEffect, useState } from "react";
import type { Api, MediaPolicy } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { Confirm, MediaControls, PageHeader } from "./controls.tsx";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardPanel, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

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

  return (
    <>
      <PageHeader>
        <h1 className="font-semibold">Storage</h1>
      </PageHeader>
      <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Media</CardTitle>
            <CardDescription>What every account saves to disk, unless the account sets its own.</CardDescription>
          </CardHeader>
          <CardPanel>{policy ? <MediaControls policy={policy} onChange={(p) => api("PUT /api/media/policy", { body: p }).then(setPolicy)} /> : <Skeleton className="h-8" />}</CardPanel>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Disk usage</CardTitle>
            <CardDescription>{usage ? `${bytes(usage.total)} in total` : "Measuring…"}</CardDescription>
            {usage && (
              <CardAction>
                <Confirm label="Delete all media" question="Delete every saved file?" onConfirm={() => deleteMedia()} />
              </CardAction>
            )}
          </CardHeader>
          {usage && Object.keys(usage.accounts).length > 0 && (
            <CardPanel>
              <ul className="divide-y">
                {Object.entries(usage.accounts).map(([account, n]) => (
                  <li key={account} className="flex items-center gap-3 py-2.5 text-sm">
                    <span className="min-w-0 flex-1 truncate">{account}</span>
                    <span className="text-muted-foreground tabular-nums">{bytes(n)}</span>
                    <Confirm label="Delete media" question={`Delete ${account}'s saved media?`} onConfirm={() => deleteMedia(account)} />
                  </li>
                ))}
              </ul>
            </CardPanel>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Server</CardTitle>
            <CardDescription>
              {stopped ? "Server stopped. You can close this window." : "The server keeps syncing in the background after you close this window."}
            </CardDescription>
            {!stopped && (
              <CardAction>
                <Button variant="outline" size="sm" onClick={() => api("POST /api/shutdown").then(() => setStopped(true))}>
                  Stop server
                </Button>
              </CardAction>
            )}
          </CardHeader>
        </Card>
      </div>
    </>
  );
}
