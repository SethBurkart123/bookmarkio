import type { Database } from "bun:sqlite";
import { randomInt } from "node:crypto";
import { digest } from "./accounts";
import type { SyncDevice, SyncInvite, SyncPerson, SyncPersonDetail, SyncRegistration, SyncRole, SyncServerSettings } from "../src/contracts";
import { WriteError } from "./writes";

/** Presence colours: readable as a caret on white and on the dark theme, and far enough apart for a few people. */
export const PERSON_COLORS = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#65a30d", "#c026d3", "#ea580c"] as const;
export type Registration = SyncRegistration;
type Role = SyncRole;
type Profile = SyncPerson;

const SESSION_MS = 90 * 86_400_000;
const INVITE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O, 1/I
const label = (value: unknown, name: string, max: number) => {
  if (typeof value !== "string" || value.includes("\0") || !value.trim() || value.trim().length > max) throw new WriteError(400, `Enter a ${name} of up to ${max} characters`);
  return value.trim();
};
/** The first part of an email address, tidied into a name: "ada.lovelace@x" reads "Ada Lovelace". */
export const nameFromEmail = (email: string) =>
  email.split("@")[0]!.split(/[._+-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ").slice(0, 60) || "Someone";
/** Ids travel as strings: a 48-bit integer is exact in JavaScript, but not in every client. */
export const userId = (owner: number) => String(owner);

export function userStore(db: Database, options: { registration?: Registration; name?: string; setupToken?: string }) {
  db.transaction(() => {
    const has = (table: string, column: string) => !!db.query(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
    if (!has("users", "name")) db.exec("ALTER TABLE users ADD COLUMN name TEXT");
    if (!has("users", "color")) db.exec("ALTER TABLE users ADD COLUMN color TEXT");
    if (!has("users", "role")) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
    if (!has("users", "createdAt")) db.exec("ALTER TABLE users ADD COLUMN createdAt INTEGER");
    if (!has("sessions", "device")) db.exec("ALTER TABLE sessions ADD COLUMN device TEXT");
    if (!has("sessions", "createdAt")) db.exec("ALTER TABLE sessions ADD COLUMN createdAt INTEGER");
    if (!has("sessions", "lastSeen")) db.exec("ALTER TABLE sessions ADD COLUMN lastSeen INTEGER");
    db.exec(`CREATE TABLE IF NOT EXISTS server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (digest TEXT PRIMARY KEY, hint TEXT NOT NULL, createdBy INTEGER REFERENCES users ON DELETE SET NULL,
        createdAt INTEGER NOT NULL, expires INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, maxUses INTEGER NOT NULL)`);
    // SYNC_ADMIN_EMAIL names an admin. A server from before roles with exactly one account makes that account its admin;
    // with more, nobody is chosen by guesswork (who wrote first says nothing about who runs the server): the operator names
    // one with SYNC_ADMIN_EMAIL. Never on a hosted service, whose accounts are strangers to each other.
    if (process.env.SYNC_ADMIN_EMAIL) db.query("UPDATE users SET role='admin' WHERE email=?").run(process.env.SYNC_ADMIN_EMAIL.trim().toLowerCase());
    if (process.env.SYNC_BILLING !== "enabled" && !db.query("SELECT 1 FROM users WHERE role='admin'").get()) {
      const only = db.query<{ id: number }, []>("SELECT id FROM users LIMIT 2").all();
      if (only.length === 1) db.query("UPDATE users SET role='admin' WHERE id=?").run(only[0]!.id);
      else if (only.length > 1) console.warn("This sync server has accounts but no admin. Set SYNC_ADMIN_EMAIL to the address of the account that runs it.");
    }
  }).immediate();

  const setting = (key: string) => db.query<{ value: string }, [string]>("SELECT value FROM server_settings WHERE key=?").get(key)?.value;
  const put = (key: string, value: string) => db.query("INSERT OR REPLACE INTO server_settings VALUES (?,?)").run(key, value);
  const userCount = () => db.query<{ n: number }, []>("SELECT count(*) n FROM users").get()!.n;
  const row = db.query<{ id: number; email: string; name: string | null; color: string | null; role: Role }, [number]>(
    "SELECT id,email,name,color,role FROM users WHERE id=?",
  );
  const findSession = db.query<{ owner: number; email: string }, [string, number]>(
    "SELECT owner,email FROM sessions JOIN users ON users.id=sessions.owner WHERE digest=? AND expires>?",
  );
  const toProfile = (u: { id: number; email: string; name: string | null; color: string | null; role: Role }): Profile => ({
    id: userId(u.id),
    email: u.email,
    name: u.name || nameFromEmail(u.email),
    color: u.color || PERSON_COLORS[u.id % PERSON_COLORS.length]!,
    role: u.role,
  });

  function registration(): Registration {
    const env = process.env.SYNC_REGISTRATION;
    if (env === "open" || env === "invite" || env === "closed") return env;
    if (!userCount()) return "open"; // the first account sets the server up
    const stored = setting("registration");
    return stored === "open" || stored === "invite" || stored === "closed" ? stored : (options.registration ?? "open");
  }

  return {
    registration,
    userCount,
    serverName: () => setting("name") || options.name || "Bookmarkio",
    settings(): SyncServerSettings {
      return { name: setting("name") || options.name || "Bookmarkio", registration: registration(), registrationLocked: !!process.env.SYNC_REGISTRATION };
    },
    updateSettings(data: { name?: unknown; registration?: unknown }) {
      if (data.name !== undefined) put("name", label(data.name, "server name", 60));
      if (data.registration !== undefined) {
        if (!["open", "invite", "closed"].includes(data.registration as string)) throw new WriteError(400, "Registration is open, invite or closed");
        if (process.env.SYNC_REGISTRATION) throw new WriteError(409, "SYNC_REGISTRATION sets registration on this server");
        put("registration", data.registration as string);
      }
    },

    /** Called inside the registration transaction: checks the invite when one is needed and returns the new user's role. */
    admit(invite: unknown): Role {
      // A hosted service's first sign-up is a customer like any other: its admins are named with SYNC_ADMIN_EMAIL.
      if (!userCount() && process.env.SYNC_BILLING !== "enabled") {
        if (options.setupToken && invite !== options.setupToken) throw new WriteError(403, "This server is still being set up on its computer");
        return "admin";
      }
      const mode = registration();
      if (mode === "closed") throw new WriteError(403, "This server isn't taking new accounts");
      if (mode === "open" && (invite === undefined || invite === "")) return "member";
      if (typeof invite !== "string" || !invite.trim()) throw new WriteError(403, "This server needs an invite code to create an account");
      const code = invite.toUpperCase().replace(/[^0-9A-Z]/g, "");
      const used = db
        .query("UPDATE invites SET uses=uses+1 WHERE digest=? AND expires>? AND uses<maxUses")
        .run(digest(code), Date.now());
      if (!used.changes) throw new WriteError(403, "That invite code isn't valid any more");
      return "member";
    },
    created(owner: number, role: Role, name: unknown) {
      const given = typeof name === "string" && name.trim() ? label(name, "name", 60) : null;
      db.query("UPDATE users SET role=?, name=coalesce(?,name), createdAt=? WHERE id=?").run(role, given, Date.now(), owner);
    },

    profile(owner: number): Profile {
      const u = row.get(owner);
      if (!u) throw new WriteError(401, "Sign in required");
      return toProfile(u);
    },
    updateProfile(owner: number, data: { name?: unknown; color?: unknown }) {
      if (data.name !== undefined) db.query("UPDATE users SET name=? WHERE id=?").run(label(data.name, "name", 60), owner);
      if (data.color !== undefined) {
        if (typeof data.color !== "string" || !/^#[0-9a-f]{6}$/i.test(data.color)) throw new WriteError(400, "Pick a colour as #rrggbb");
        db.query("UPDATE users SET color=? WHERE id=?").run(data.color.toLowerCase(), owner);
      }
      return this.profile(owner);
    },
    lookup(email: string): Profile | undefined {
      const u = db.query<{ id: number }, [string]>("SELECT id FROM users WHERE email=?").get(email.trim().toLowerCase());
      return u ? toProfile(row.get(u.id)!) : undefined;
    },
    users(): SyncPersonDetail[] {
      return db
        .query<{ id: number; email: string; name: string | null; color: string | null; role: Role; createdAt: number | null; lastSeen: number | null }, []>(
          "SELECT id,email,name,color,role,createdAt,(SELECT max(lastSeen) FROM sessions WHERE owner=users.id) lastSeen FROM users ORDER BY createdAt,email",
        )
        .all()
        .map((u) => ({ ...toProfile(u), createdAt: u.createdAt, lastSeen: u.lastSeen }));
    },
    setRole(target: number, role: unknown) {
      if (role !== "admin" && role !== "member") throw new WriteError(400, "A role is admin or member");
      if (!row.get(target)) throw new WriteError(404, "No such person");
      db.transaction(() => {
        db.query("UPDATE users SET role=? WHERE id=?").run(role, target);
        if (!db.query("SELECT 1 FROM users WHERE role='admin'").get()) throw new WriteError(409, "A server keeps at least one admin");
      }).immediate();
    },
    isAdmin: (owner: number) => row.get(owner)?.role === "admin",
    exists: (owner: number) => !!row.get(owner),

    /**
     * Starts a sign-in for owner as a named device, if the password hash checked a moment ago is still the account's
     * (a password change in between wins). Expired sign-ins are cleared on the way.
     */
    startSession(token: string, owner: number, passwordHash: string, device: unknown) {
      const now = Date.now();
      const name = typeof device === "string" && device.trim() ? device.trim().slice(0, 80) : "Unknown device";
      db.query("DELETE FROM sessions WHERE expires<=?").run(now);
      const started = db
        .query("INSERT INTO sessions(digest,owner,expires,device,createdAt,lastSeen) SELECT ?,id,?,?,?,? FROM users WHERE id=? AND password=?")
        .run(digest(token), now + SESSION_MS, name, now, now, owner, passwordHash);
      if (!started.changes) throw new WriteError(401, "Sign in again");
    },
    /** Who a sign-in's key (the digest of its token) belongs to, while it lasts. */
    session: (key: string) => findSession.get(key, Date.now()) ?? undefined,
    endSession(key: string) {
      db.query("DELETE FROM sessions WHERE digest=?").run(key);
    },
    /** lastSeen moves at most once a minute. */
    seen(key: string) {
      db.query("UPDATE sessions SET lastSeen=? WHERE digest=? AND (lastSeen IS NULL OR lastSeen<?)").run(Date.now(), key, Date.now() - 60_000);
    },
    devices(owner: number, currentKey: string): SyncDevice[] {
      return db
        .query<{ digest: string; device: string | null; createdAt: number | null; lastSeen: number | null }, [number, number]>(
          "SELECT digest,device,createdAt,lastSeen FROM sessions WHERE owner=? AND expires>? ORDER BY lastSeen DESC",
        )
        .all(owner, Date.now())
        .map((s) => ({ id: s.digest.slice(0, 16), name: s.device || "Unknown device", createdAt: s.createdAt ?? 0, lastSeen: s.lastSeen ?? 0, current: s.digest === currentKey }));
    },
    /** The key of one of owner's sign-ins, by the device id the Devices list shows. */
    deviceSession(owner: number, id: string): string {
      if (!/^[0-9a-f]{16}$/.test(id)) throw new WriteError(400, "Invalid device");
      const found = db.query<{ digest: string }, [number, string]>("SELECT digest FROM sessions WHERE owner=? AND substr(digest,1,16)=?").get(owner, id);
      if (!found) throw new WriteError(404, "That device is already signed out");
      return found.digest;
    },

    createInvite(owner: number, data: { maxUses?: unknown; days?: unknown }): SyncInvite {
      const maxUses = data.maxUses === undefined ? 1 : Number(data.maxUses);
      const days = data.days === undefined ? 7 : Number(data.days);
      if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) throw new WriteError(400, "An invite works 1 to 100 times");
      if (!Number.isInteger(days) || days < 1 || days > 90) throw new WriteError(400, "An invite lasts 1 to 90 days");
      const raw = Array.from({ length: 8 }, () => INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)]).join("");
      const code = raw.slice(0, 4) + "-" + raw.slice(4);
      const invite = { hint: raw.slice(-2), createdAt: Date.now(), expires: Date.now() + days * 86_400_000, uses: 0, maxUses };
      db.query("INSERT INTO invites VALUES (?,?,?,?,?,?,?)").run(digest(raw), invite.hint, owner, invite.createdAt, invite.expires, 0, maxUses);
      return { id: digest(raw).slice(0, 16), code, ...invite };
    },
    invites(): SyncInvite[] {
      return db
        .query<{ digest: string; hint: string; createdAt: number; expires: number; uses: number; maxUses: number }, [number]>(
          "SELECT digest,hint,createdAt,expires,uses,maxUses FROM invites WHERE expires>? AND uses<maxUses ORDER BY createdAt DESC",
        )
        .all(Date.now())
        .map(({ digest, ...i }) => ({ id: digest.slice(0, 16), ...i }));
    },
    revokeInvite(id: string) {
      if (!/^[0-9a-f]{16}$/.test(id)) throw new WriteError(400, "Invalid invite");
      db.query("DELETE FROM invites WHERE substr(digest,1,16)=?").run(id);
    },
  };
}
export type Users = ReturnType<typeof userStore>;
