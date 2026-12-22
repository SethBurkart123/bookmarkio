import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("hosted accounts enforce owner quotas, rotate credentials and erase the library", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookmarkio-account-"));
  const delivered = Promise.withResolvers<{ token: string; resetUrl: string; appUrl: string }>();
  const mail = Bun.serve({
    port: 0,
    async fetch(req) {
      delivered.resolve(await req.json());
      return new Response(null, { status: 204 });
    },
  });
  const proc = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    stdout: "pipe",
    stderr: "inherit",
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      SYNC_DATABASE: join(dir, "db"),
      SYNC_SHARE_LIMIT: "1",
      SYNC_STORAGE_LIMIT_BYTES: "5",
      SYNC_BILLING: "enabled",
      SYNC_MAIL_WEBHOOK: mail.url.href,
      SYNC_PUBLIC_ORIGIN: "https://reader.example",
    },
  });
  try {
    const base = new TextDecoder().decode((await proc.stdout.getReader().read()).value).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
    const account = { email: "owner@example.org", password: "old-passphrase" };
    let token = "";
    const req = (path: string, method = "GET", data?: unknown) =>
      fetch(base + path, {
        method,
        headers: {
          origin: "https://reader.example",
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
    token = (await (await req("/v1/register", "POST", account)).json()).token;
    const info = () => req("/v1/account").then((r) => r.json());
    expect(await info()).toMatchObject({
      email: account.email,
      plan: "free",
      storageLimitBytes: 5,
      storageBytes: 0,
      shareLimit: 1,
      shareCount: 0,
    });
    expect((await info()).trialEndsAt).toBeGreaterThan(Date.now());
    const hash = (s: string) => createHash("sha256").update(s).digest("hex");
    const put = (s: string) =>
      fetch(base + "/v1/blobs/" + hash(s), { method: "PUT", headers: { authorization: "Bearer " + token }, body: s });
    expect((await put("abc")).status).toBe(204);
    expect((await put("abc")).status).toBe(204);
    const media = await fetch(base + "/media/" + hash("abc"), { headers: { authorization: "Bearer " + token } });
    expect([media.status, media.headers.get("cache-control")]).toEqual([200, "private, max-age=31536000, immutable"]);
    expect((await put("def")).status).toBe(413);
    expect((await put("0123456789")).status).toBe(413);
    expect((await info()).storageBytes).toBe(3);
    const stamp = "0000000000000001-00000000-0000-0000-0000-000000000001";
    const changes = ["one", "two"].flatMap((id) =>
      [
        ["$alive", true],
        ["kind", "note"],
        ["title", id],
      ].map(([field, value]) => ({ entity: "page", id, field, value, stamp })),
    );
    expect((await req("/v1/exchange", "POST", { cursor: 0, changes })).status).toBe(200);
    const share = (targetId: string) => req("/v1/shares", "POST", { kind: "page", targetId });
    const publicLink = (await (await share("one")).json()).url;
    expect(typeof publicLink).toBe("string");
    expect((await share("one")).status).toBe(200);
    expect((await share("two")).status).toBe(402);
    expect((await req("/v1/password", "POST", { password: account.password, newPassword: "changed-passphrase" })).status).toBe(204);
    expect((await req("/v1/account")).status).toBe(401);
    expect((await req("/v1/login", "POST", account)).status).toBe(401);
    token = (await (await req("/v1/login", "POST", { ...account, password: "changed-passphrase" })).json()).token;
    expect((await req("/v1/password-reset/request", "POST", { email: account.email })).status).toBe(204);
    const reset = await delivered.promise;
    expect(reset.resetUrl).toBe("https://reader.example/#/reset/" + reset.token);
    expect(reset.appUrl).toBe("bookmarkio://reset?server=https%3A%2F%2Freader.example&token=" + reset.token);
    const payload = { token: reset.token, newPassword: "recovered-passphrase" };
    expect((await req("/v1/password-reset/confirm", "POST", payload)).status).toBe(204);
    expect((await req("/v1/password-reset/confirm", "POST", payload)).status).toBe(400);
    expect((await req("/v1/account")).status).toBe(401);
    token = (await (await req("/v1/login", "POST", { ...account, password: payload.newPassword })).json()).token;
    expect((await req("/v1/account", "DELETE", { password: account.password })).status).toBe(401);
    expect((await req("/v1/account", "DELETE", { password: payload.newPassword })).status).toBe(204);
    expect((await req(publicLink)).status).toBe(404);
    expect((await req("/v1/account")).status).toBe(401);
    token = (await (await req("/v1/register", "POST", account)).json()).token;
    expect((await info()).storageBytes).toBe(0);
    expect((await req("/v1/blobs/" + hash("abc"))).status).toBe(404);
  } finally {
    proc.kill();
    await proc.exited;
    mail.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("startup migrates existing accounts and collects only old unreferenced blobs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookmarkio-gc-"));
  const filename = join(dir, "relay.db");
  const directory = join(filename + ".blobs", "1");
  const live = "a".repeat(64),
    orphan = "b".repeat(64),
    fresh = "c".repeat(64);
  await mkdir(directory, { recursive: true });
  const old = new Date(Date.now() - 8 * 86400_000);
  for (const hash of [live, orphan, fresh, crypto.randomUUID()+".part"]) {
    await Bun.write(join(directory, hash), "content");
    if (hash !== fresh) await utimes(join(directory, hash), old, old);
  }
  const db = new Database(filename, { create: true });
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL);
    INSERT INTO users VALUES (1,'old@example.org','unused');
    CREATE TABLE changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users, entity TEXT NOT NULL,
      id TEXT NOT NULL,field TEXT NOT NULL,value TEXT NOT NULL,stamp TEXT NOT NULL,UNIQUE(owner,entity,id,field));`);
  db.query("INSERT INTO changes(owner,entity,id,field,value,stamp) VALUES(1,'bookmark','post','attachments',?,'stamp')").run(
    JSON.stringify([{ sha256: live }]),
  );
  db.close();
  const proc = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    stdout: "pipe",
    stderr: "inherit",
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: filename },
  });
  try {
    expect((await proc.stdout.getReader().read()).done).toBe(false);
    expect((await readdir(directory)).sort()).toEqual([live, fresh]);
  } finally {
    proc.kill();
    await proc.exited;
    await rm(dir, { recursive: true, force: true });
  }
});
