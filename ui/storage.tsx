import { useEffect, useState } from "react";
import type { Api, MediaPolicy } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { Confirm, MediaControls } from "./controls.tsx";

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
      <h1>Storage</h1>
      <section>
        <h2>Media</h2>
        <p className="muted">What every account saves to disk, unless the account sets its own.</p>
        {policy && <MediaControls policy={policy} onChange={(p) => api("PUT /api/media/policy", { body: p }).then(setPolicy)} />}
      </section>

      <section>
        <h2>Disk usage</h2>
        {usage && (
          <>
            <p>
              Total <strong>{bytes(usage.total)}</strong>
            </p>
            <ul className="usage">
              {Object.entries(usage.accounts).map(([account, n]) => (
                <li key={account}>
                  <span>{account}</span>
                  <span className="muted">{bytes(n)}</span>
                  <Confirm label="Delete media" question={`Delete ${account}'s saved media?`} onConfirm={() => deleteMedia(account)} />
                </li>
              ))}
            </ul>
            <Confirm label="Delete all media" question="Delete every saved file?" onConfirm={() => deleteMedia()} />
          </>
        )}
      </section>

      <section>
        <h2>Server</h2>
        <p className="muted">The server keeps syncing in the background after you close this window.</p>
        {stopped ? <p>Server stopped. You can close this window.</p> : <button onClick={() => api("POST /api/shutdown").then(() => setStopped(true))}>Stop server</button>}
      </section>
    </>
  );
}
