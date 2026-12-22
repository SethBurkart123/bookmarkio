import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { WriteError } from "./writes";

export const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const secret = () => randomBytes(32).toString("base64url");
const day = 86_400_000;
function setting(key: string, fallback: number) {
  if (!process.env[key]) return fallback;
  const n = Number(process.env[key]);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid " + key);
  return n;
}
function password(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length < 10 || value.length > 1024 || value.includes("\0"))
    throw new WriteError(400, "Enter a password between 10 and 1024 characters");
}
type User = {
  id: number;
  email: string;
  password: string;
  plan: "free" | "pro" | "pro_plus";
  trialEndsAt: number | null;
  storageBytes: number;
};
export function accountStore(db: Database, directory: (owner: number) => string) {
  const billingEnabled = process.env.SYNC_BILLING === "enabled";
  const trialDays = setting("SYNC_TRIAL_DAYS", 14);
  db.transaction(() => {
    if (!db.query("SELECT 1 FROM pragma_table_info('users') WHERE name='plan'").get())
      db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free'; ALTER TABLE users ADD COLUMN trialEndsAt INTEGER");
    if (!db.query("SELECT 1 FROM pragma_table_info('users') WHERE name='storageBytes'").get())
      db.exec("ALTER TABLE users ADD COLUMN storageBytes INTEGER NOT NULL DEFAULT 0");
    db.exec("CREATE TABLE IF NOT EXISTS deleted_blob_owners(owner INTEGER PRIMARY KEY)");
    db.exec(
      "CREATE TABLE IF NOT EXISTS password_resets(owner INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)",
    );
  }).immediate();
  const byId = db.query<User, [number]>("SELECT * FROM users WHERE id=?");
  function limits(owner: number) {
    const user = byId.get(owner);
    if (!user) throw new WriteError(401, "Sign in required");
    const tier = user.plan === "free" && (user.trialEndsAt ?? 0) > Date.now() ? "pro" : user.plan;
    const defaults = { free: [256, 1], pro: [10 * 1024, 25], pro_plus: [100 * 1024, 250] } as const;
    const [mib, shares] = defaults[tier];
    const limit = (kind: string, fallback: number) => {
      const value = setting("SYNC_" + kind, setting("SYNC_" + tier.toUpperCase() + "_" + kind, billingEnabled ? fallback : -1));
      return value < 0 ? null : value;
    };
    return {
      storageBytes: user.storageBytes,
      email: user.email,
      plan: user.plan,
      trialEndsAt: user.trialEndsAt,
      billingEnabled,
      passwordResetEnabled: Boolean(process.env.SYNC_MAIL_WEBHOOK),
      storageLimitBytes: limit("STORAGE_LIMIT_BYTES", mib * 1024 * 1024),
      shareLimit: limit("SHARE_LIMIT", shares),
    };
  }
  function eraseBlobs(owner: number) {
    rmSync(directory(owner), { recursive: true, force: true });
    db.query("DELETE FROM deleted_blob_owners WHERE owner=?").run(owner);
  }
  for (const { owner } of db.query<{ owner: number }, []>("SELECT owner FROM deleted_blob_owners").all()) eraseBlobs(owner);
  const shareCount = (owner: number) => db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM shares WHERE owner=?").get(owner)!.n;
  function revoke(owner: number) {
    db.query("DELETE FROM sessions WHERE owner=?").run(owner);
    db.query("DELETE FROM password_resets WHERE owner=?").run(owner);
  }
  const replacePassword = db.transaction((owner: number, hash: string) => {
    db.query("UPDATE users SET password=? WHERE id=?").run(hash, owner);
    revoke(owner);
  });
  async function verify(owner: number, current: unknown) {
    const user = byId.get(owner);
    if (!user || typeof current !== "string" || current.length > 1024 || !(await Bun.password.verify(current, user.password)))
      throw new WriteError(401, "Incorrect password");
    return user.password;
  }
  function unchanged(owner: number, hash: string) {
    if (byId.get(owner)?.password !== hash) throw new WriteError(401, "Sign in again");
  }
  /** The blob bytes kept for an account, and each source account's share of them (a shared file counts once). */
  function usage(owner: number) {
    const dir = directory(owner);
    const sizes = new Map<string, number>();
    for (const name of existsSync(dir) ? readdirSync(dir) : [])
      if (/^[0-9a-f]{64}$/.test(name)) sizes.set(name, statSync(join(dir, name), { throwIfNoEntry: false })?.size ?? 0);
    const total = [...sizes.values()].reduce((sum, n) => sum + n, 0);
    const accounts: Record<string, number> = {};
    for (const { account, sha } of db.query<{ account: string; sha: string }, [number]>(`
      SELECT i.value->>'$' AS account, a.value->>'$.sha256' AS sha FROM (SELECT c.owner, c.id, j.value FROM changes c, json_each(c.value) j
        WHERE c.owner=? AND c.entity='bookmark' AND c.field='attachments') a
      JOIN changes i ON i.owner=a.owner AND i.entity='bookmark' AND i.id=a.id AND i.field='accountId'
      JOIN changes alive ON alive.owner=a.owner AND alive.entity='bookmark' AND alive.id=a.id AND alive.field='$alive' AND alive.value='true'`).all(owner)) {
      const bytes = sizes.get(sha);
      if (bytes === undefined) continue;
      accounts[account] = (accounts[account] ?? 0) + bytes;
      sizes.delete(sha);
    }
    return { total, accounts };
  }
  return {
    usage,
    limits,
    trial: () => (billingEnabled && trialDays ? Date.now() + trialDays * day : null),
    info: (owner: number) => ({ ...limits(owner), shareCount: shareCount(owner) }),
    share(owner: number) {
      const cap = limits(owner).shareLimit;
      if (cap !== null && shareCount(owner) >= cap) throw new WriteError(402, "Share limit reached");
    },
    blob(owner: number, bytes: number) {
      const { storageLimitBytes, storageBytes } = limits(owner);
      if (bytes && storageLimitBytes !== null && storageBytes + bytes > storageLimitBytes)
        throw new WriteError(413, "Storage limit reached");
      if (bytes) db.query("UPDATE users SET storageBytes=storageBytes+? WHERE id=?").run(bytes, owner);
    },
    async change(owner: number, current: unknown, next: unknown) {
      password(next);
      const old = await verify(owner, current);
      const hash = await Bun.password.hash(next, "argon2id");
      db.transaction(() => {
        unchanged(owner, old);
        replacePassword(owner, hash);
      }).immediate();
    },
    async remove(owner: number, current: unknown, closeBilling: (owner: number) => Promise<void>) {
      const old = await verify(owner, current);
      unchanged(owner, old);
      await this.erase(owner, closeBilling, old);
    },
    /** Deletes an account and everything in it; an admin removing someone passes no password hash to hold. */
    async erase(owner: number, closeBilling: (owner: number) => Promise<void>, old?: string) {
      await closeBilling(owner);
      db.transaction(() => {
        if (old) unchanged(owner, old);
        db.query("DELETE FROM library_words WHERE rowid IN (SELECT row FROM library_items WHERE owner=?)").run(owner);
        for (const item of db
          .query<
            { first_cue: number; last_cue: number },
            [number]
          >("SELECT first_cue,last_cue FROM library_items WHERE owner=? AND first_cue IS NOT NULL")
          .all(owner))
          db.query("DELETE FROM library_cues WHERE rowid BETWEEN ? AND ?").run(item.first_cue, item.last_cue);
        for (const table of ["library_cursor_v2", "library_items", "shares", "changes", "sessions"])
          db.query("DELETE FROM " + table + " WHERE owner=?").run(owner);
        if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_cursor'").get())
          db.query("DELETE FROM library_cursor WHERE owner=?").run(owner);
        db.query("INSERT INTO deleted_blob_owners VALUES(?)").run(owner);
        db.query("DELETE FROM users WHERE id=?").run(owner);
      }).immediate();
      eraseBlobs(owner);
    },
    async request(email: unknown) {
      const webhook = process.env.SYNC_MAIL_WEBHOOK;
      if (!webhook) throw new WriteError(503, "Password reset mail is unavailable");
      if (typeof email !== "string" || email.length > 254) throw new WriteError(400, "Invalid email");
      const user = db.query<User, [string]>("SELECT * FROM users WHERE email=?").get(email.trim().toLowerCase());
      if (!user) return;
      const token = secret();
      db.query("INSERT OR REPLACE INTO password_resets VALUES(?,?,?)").run(user.id, digest(token), Date.now() + 30 * 60_000);
      const origin = process.env.SYNC_PUBLIC_ORIGIN || undefined;
      void fetch(webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          email: user.email,
          token,
          resetUrl: origin && new URL("/#/reset/" + token, origin).href,
          // Opens the form in the iPhone app; the mail can offer it beside the web page.
          appUrl: origin && "bookmarkio://reset?" + new URLSearchParams({ server: new URL(origin).origin, token }),
        }),
      })
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
        })
        .catch(() => console.error("Password reset mail delivery failed"));
    },
    async confirm(token: unknown, next: unknown) {
      password(next);
      if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw new WriteError(400, "Invalid or expired reset token");
      const query = db.query<{ owner: number }, [string, number]>("SELECT owner FROM password_resets WHERE digest=? AND expires>?");
      const key = digest(token);
      if (!query.get(key, Date.now())) throw new WriteError(400, "Invalid or expired reset token");
      const hash = await Bun.password.hash(next, "argon2id");
      return db.transaction(() => {
        const reset = query.get(key, Date.now());
        if (!reset) throw new WriteError(400, "Invalid or expired reset token");
        replacePassword(reset.owner, hash);
        return reset.owner;
      }).immediate();
    },
    collect(owner: number) {
      const cutoff = Date.now() - 7 * day;
      const live = new Set<string>();
      const rows = db.query<
        { value: string },
        [number]
      >(`SELECT c.value FROM changes c WHERE c.owner=? AND c.entity='bookmark' AND c.field='attachments'
        AND NOT EXISTS(SELECT 1 FROM changes d WHERE d.owner=c.owner AND d.entity=c.entity AND d.id=c.id AND d.field='$alive' AND d.value='false')`);
      for (const row of rows.iterate(owner)) {
        const attachments = JSON.parse(row.value);
        if (Array.isArray(attachments)) for (const a of attachments) if (typeof a?.sha256 === "string") live.add(a.sha256);
      }
      let bytes = 0;
      const dir = directory(owner);
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const path = join(dir, name);
        const stat = statSync(path, { throwIfNoEntry: false });
        if (!stat?.isFile()) continue;
        if (!/^[0-9a-f]{64}$/.test(name)) {
          if (/^[0-9a-f-]{36}\.part$/.test(name) && stat.mtimeMs < cutoff) rmSync(path, { force: true });
          continue;
        }
        if (!live.has(name) && stat.mtimeMs < cutoff) rmSync(path);
        else bytes += stat.size;
      }
      db.query("UPDATE users SET storageBytes=? WHERE id=?").run(bytes, owner);
    },
  };
}
