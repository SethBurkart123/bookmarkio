import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("the hosted browser session is same-origin, revocable and separate from desktop bearer access", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookmarkio-session-"));
  const proc = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "relay.db"), SYNC_PUBLIC_ORIGIN: "https://library.example", SYNC_REGISTRATION: "open" },
    stdout: "pipe", stderr: "inherit",
  });
  try {
    const line = await proc.stdout.getReader().read();
    const base = new TextDecoder().decode(line.value).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
    const origin = "https://library.example";
    const account = { email: "reader@example.org", password: "temporary-test-password" };
    const post = (path: string, data: unknown, headers: Record<string,string> = {}) => fetch(base + path, {
      method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(data),
    });
    expect((await post("/web/register", account, { origin: "https://other.example" })).status).toBe(403);
    const created = await post("/web/register", account);
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({email: account.email});
    const attributes = created.headers.get("set-cookie")!;
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(attributes).toContain(attr);
    const cookie = attributes.split(";")[0]!;
    const session = () => fetch(base + "/web/session", {headers:{cookie}}).then(res => res.json());
    expect(await session()).toMatchObject({email:account.email,passwordResetEnabled:false});
    const details = await fetch(base + "/v1/account",{headers:{cookie}});
    expect(await details.json()).toMatchObject({email:account.email,storageLimitBytes:null,shareLimit:null});
    expect((await post("/v1/password", {}, {cookie,origin:"https://other.example"})).status).toBe(403);
    const foreign: Record<string,string>[] = [{origin: ""}, {origin: "https://other.example"}, {"sec-fetch-site": "cross-site"}];
    for (const headers of foreign)
      expect((await post("/v1/library/pages", {title:"Unwanted"}, {cookie, ...headers})).status).toBe(403);
    expect((await post("/v1/library/pages", {title:"Unwanted"}, {cookie, "content-type":"text/plain"})).status).toBe(415);
    expect((await post("/v1/exchange", {cursor:0,changes:[]}, {cookie})).status).toBe(401);
    const {token} = await (await post("/v1/login", account)).json();
    expect((await post("/v1/exchange", {cursor:0,changes:[]}, {authorization:"Bearer " + token})).status).toBe(200);
    const out = await post("/web/logout", {}, {cookie});
    expect([out.status, out.headers.get("clear-site-data")]).toEqual([204, '"cache"']);
    expect((await session()).email).toBe(null);
    expect((await fetch(base + "/v1/library/bookmarks", {headers:{cookie}})).status).toBe(401);
  } finally {
    proc.kill();
    await proc.exited;
    await rm(dir, {recursive:true, force:true});
  }
});
