import { useState } from "react";
import type { Account, AccountStatus, AppEvent, MediaPolicy } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Confirm, MediaControls } from "./controls.tsx";

const STATUS: Record<AccountStatus, string> = { idle: "Ready", syncing: "Syncing", paused: "Paused", needs_auth: "Signed out" };

type Props = { accounts: Account[]; plugins: { id: string; name: string }[]; apply(e: AppEvent): void };

export function Accounts({ accounts, plugins, apply }: Props) {
  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  return (
    <>
      <h1>Accounts</h1>
      <div className="row">
        {plugins.map((p) => (
          <button key={p.id} onClick={() => api("POST /api/accounts", { body: { plugin: p.id } }).then((account) => apply({ type: "account", account }))}>
            Connect {p.name}
          </button>
        ))}
      </div>
      {accounts.length === 0 ? (
        <p className="muted">No accounts yet. Connecting opens a browser window where you sign in once.</p>
      ) : (
        <ul className="accounts">
          {accounts.map((a) => (
            <AccountRow key={a.id} account={a} name={names[a.plugin] ?? a.plugin} apply={apply} />
          ))}
        </ul>
      )}
    </>
  );
}

function AccountRow({ account: a, name, apply }: { account: Account; name: string; apply(e: AppEvent): void }) {
  const [copied, setCopied] = useState(false);
  const id = a.id;
  const setMedia = (media: MediaPolicy | null) => api("PATCH /api/accounts/:id", { id, body: { media } }).then((account) => apply({ type: "account", account }));
  const copyPrompt = () => navigator.clipboard.writeText(fixPrompt(a)).then(() => setCopied(true));

  return (
    <li className="card account">
      <header>
        <strong>{name}</strong>
        <span className="muted">{id}</span>
        <span className="status" data-status={a.status}>
          {STATUS[a.status]}
        </span>
      </header>
      <p className="muted">{a.lastSyncedAt ? `Last synced ${ago(a.lastSyncedAt)}` : "Never synced"}</p>

      {a.status === "needs_auth" && (
        <div className="row">
          <button className="primary" onClick={() => api("POST /api/accounts/:id/signin", { id })}>Sign in</button>
          <span className="muted">A browser window opens. Log in, then close it.</span>
        </div>
      )}
      {a.status === "idle" && (
        <div className="row">
          <button className="primary" onClick={() => api("POST /api/accounts/:id/sync", { id })}>Sync now</button>
          {a.lastError && <span className="muted">{a.lastError}</span>}
        </div>
      )}
      {a.status === "syncing" && <progress aria-label={`Syncing ${id}`} />}
      {a.status === "paused" && (
        <>
          <pre className="error">{a.lastError ?? "Sync failed."}</pre>
          <div className="row">
            <button className="primary" onClick={copyPrompt}>{copied ? "Copied" : "Copy fix prompt"}</button>
            <button onClick={() => api("POST /api/accounts/:id/resume", { id })}>Resume</button>
          </div>
        </>
      )}

      <label>
        <input
          type="checkbox"
          checked={!a.media}
          onChange={(e) => (e.target.checked ? setMedia(null) : api("GET /api/media/policy").then(setMedia))}
        />
        Use global media settings
      </label>
      {a.media && <MediaControls policy={a.media} onChange={setMedia} />}

      <div className="row end">
        <Confirm label="Remove" question="Delete its browser profile, bookmarks and media?" onConfirm={() => api("DELETE /api/accounts/:id", { id }).then(() => apply({ type: "account.deleted", id }))} />
      </div>
    </li>
  );
}

function fixPrompt(a: Account) {
  return `My bookmarkest account "${a.id}" (plugin "${a.plugin}") is paused because its sync failed:

${a.lastError ?? "(no error recorded)"}

Repair the plugin using the bookmarkest MCP server at ${location.origin}/mcp. Follow this loop:
1. inspect_account "${a.id}": read the error, the last sync log and the plugin source.
2. capture: load the relevant page in the account's signed-in browser and look at its DOM, screenshot and JSON responses.
3. write_plugin: rewrite the plugin to match what the platform sends now.
4. test_sync "${a.id}": dry-run it. If it errors or the items look wrong, go back to step 2.
5. resume_account "${a.id}": only once test_sync returns correct items.`;
}
