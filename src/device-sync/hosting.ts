// The desktop app serving sync itself: the same server as a standalone one, started inside this process on the LAN
// and Tailscale, so a phone (or another computer) syncs with this Mac and nothing else is needed.
import { existsSync, mkdirSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Hosting } from "../contracts";
import { HOME } from "../paths";
import { store } from "../store";
import { createSyncServer, type SyncServer } from "../../sync-server/server";

export const HOSTING_PORT = Number(process.env.BOOKMARKIO_SYNC_PORT ?? 4786);
type Saved = { enabled: boolean; port: number };

const isTailscale = (ip: string) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b! >= 64 && b! <= 127;
};

/** The MagicDNS name of this computer on its tailnet, when the Tailscale CLI is there to ask. */
async function tailscaleName(): Promise<string | undefined> {
  const candidates = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
  for (const bin of candidates) {
    if (bin.startsWith("/") && !existsSync(bin)) continue;
    try {
      const proc = Bun.spawn([bin, "status", "--json", "--self", "--peers=false"], { stdout: "pipe", stderr: "ignore" });
      const timer = setTimeout(() => proc.kill(), 2000);
      const out = await new Response(proc.stdout).text();
      clearTimeout(timer);
      const name = (JSON.parse(out) as { Self?: { DNSName?: string } }).Self?.DNSName?.replace(/\.$/, "");
      if (name) return name;
    } catch {}
  }
}

export function createHosting(onStarted: (url: string) => void) {
  let server: SyncServer | undefined;
  let error: string | null = null;
  let starting: Promise<void> | undefined;
  let name: string | undefined;
  const saved = () => store.setting<Saved>("hosting", { enabled: false, port: HOSTING_PORT });

  // Only this app may make the first account: someone else on the network can't claim the server while it starts.
  const setupToken = crypto.randomUUID();

  async function start() {
    if (server) return;
    const { port } = saved();
    const folder = join(HOME, "sync-host");
    mkdirSync(folder, { recursive: true });
    try {
      server = await createSyncServer({
        database: join(folder, "sync.sqlite"),
        hostname: "0.0.0.0",
        port,
        registration: "invite",
        name: hostname().replace(/\.local$/, ""),
        embedded: true,
        setupToken,
      });
      error = null;
      void tailscaleName().then((n) => (name = n));
      onStarted(local());
    } catch (e) {
      const code = (e as { code?: string }).code;
      error = code === "EADDRINUSE" ? `Port ${port} is already in use on this computer. Is another sync server running?` : (e as Error).message;
      throw new Error(error);
    }
  }

  const local = () => `http://127.0.0.1:${saved().port}`;

  function state(): Hosting {
    const { enabled, port } = saved();
    const addresses: Hosting["addresses"] = [];
    if (name) addresses.push({ kind: "tailscale-name", url: `http://${name}:${port}`, label: "Tailscale" });
    for (const list of Object.values(networkInterfaces()))
      for (const net of list ?? []) {
        if (net.internal || net.family !== "IPv4") continue;
        if (isTailscale(net.address)) addresses.push({ kind: "tailscale", url: `http://${net.address}:${port}`, label: "Tailscale address" });
        else addresses.push({ kind: "lan", url: `http://${net.address}:${port}`, label: "Same Wi-Fi or network" });
      }
    addresses.push({ kind: "local", url: local(), label: "This computer" });
    const order = { "tailscale-name": 0, tailscale: 1, lan: 2, local: 3 };
    addresses.sort((a, b) => order[a.kind] - order[b.kind]);
    return { enabled, port, running: !!server, error, addresses };
  }

  return {
    state,
    local,
    server: () => server,
    /** Starts the server at launch when it was on. */
    async resume() {
      if (!saved().enabled) return;
      starting ??= start().catch(() => {}).finally(() => (starting = undefined));
      await starting;
    },
    /**
     * Turns hosting on: starts the server and makes this person its first account (its admin), or signs them in
     * when the server already has accounts. Returns the address and credentials the app then syncs with.
     */
    async enable(account: { name: string; email: string; password: string }) {
      store.setSetting("hosting", { ...saved(), enabled: true });
      try {
        await start();
      } catch (e) {
        store.setSetting("hosting", { ...saved(), enabled: false });
        throw e;
      }
      const first = server!.info().firstRun;
      if (first) {
        const res = await fetch(local() + "/v1/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...account, device: "Setup", invite: setupToken }),
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Couldn't create the account");
        // That sign-in only made the account and names the server after its owner; the app signs in next as itself.
        const { token } = (await res.json()) as { token: string };
        const first = account.name.trim().split(/\s+/)[0];
        const kind = process.platform === "darwin" ? "Mac" : process.platform === "win32" ? "PC" : "computer";
        await fetch(local() + "/v1/admin/settings", { method: "PATCH", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ name: `${first}'s ${kind}` }) });
        await fetch(local() + "/v1/logout", { method: "POST", headers: { authorization: "Bearer " + token } });
      }
      return { remote: local(), register: false };
    },
    async disable() {
      store.setSetting("hosting", { ...saved(), enabled: false });
      const running = server;
      server = undefined;
      error = null;
      await running?.stop();
    },
    async stop() {
      await server?.stop();
      server = undefined;
    },
  };
}
export type HostingService = ReturnType<typeof createHosting>;
