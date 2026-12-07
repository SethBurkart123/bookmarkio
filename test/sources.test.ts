import { afterAll, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Access, Bookmark, Media, SearchIndex, Source, Sync } from "../src/contracts";
import { paths } from "../src/paths";
import { serve } from "../src/server";
import { store } from "../src/store";

const deps = {
  access: { signIn: mock(() => new Promise<void>(() => {})) } as unknown as Access,
  media: { save: mock() } as unknown as Media,
  index: { upsert: mock(), remove: mock(async () => {}) } as unknown as SearchIndex,
  sync: { run: mock(async () => {}) } as unknown as Sync,
};
const server = serve(deps, 0);
const tmp = mkdtempSync(join(tmpdir(), "bookmarkest-sources-"));
const mine: string[] = []; // files this test puts in the shared personal and bundled folders
afterAll(() => {
  server.stop();
  for (const key of ["locations", "sources"]) store.setSetting(key, []);
  store.setSetting("installed", {});
  for (const file of mine) rmSync(file, { force: true });
  rmSync(tmp, { recursive: true, force: true });
});

const call = async (route: string, body?: unknown) => {
  const [method, path] = route.split(" ");
  const res = await fetch(server.url + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const json: any = await res.json();
  return res.ok ? json : { status: res.status, error: json.error as string };
};
const list = (): Promise<Source[]> => call("GET /api/sources");
const source = async (location: string) => (await list()).find((s) => s.location === location);
const plugins = async (): Promise<{ id: string; name: string }[]> => (await call("GET /api/plugins")).map(({ id, name }: { id: string; name: string }) => ({ id, name }));
const write = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
const plugin = (id: string, name: string, extra = "") =>
  `import { html, type Plugin } from "bookmarkest";\n${extra}\nexport default { id: "${id}", name: "${name}", render: (b) => html\`<p>${name} \${b.text}</p>\` } satisfies Plugin;`;

const bookmark = (plugin: string): Bookmark => ({
  id: `${plugin}:1`, accountId: plugin, plugin, externalId: "1", url: "https://e.test/1", text: "<hi>", savedAt: "2026-01-01T00:00:00Z", attachments: [], meta: {}, collections: [], tags: [],
});

function gitRepo(name: string, files: Record<string, string>) {
  const dir = join(tmp, name);
  for (const [file, text] of Object.entries(files)) write(join(dir, file), text);
  commit(dir, "init");
  return dir;
}
function commit(dir: string, message: string) {
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd: dir }).exitCode).toBe(0);
  if (!existsSync(join(dir, ".git"))) git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", message);
}

test("a folder outside the repo is a live location: its plugins import bookmarkest, load, render and hot-reload", async () => {
  const ext = join(tmp, "dev");
  write(join(ext, "extp.ts"), plugin("extp", "Ext"));
  write(join(ext, "plugins.json"), JSON.stringify([{ id: "extp", name: "Ext", description: "Saved exts" }]));
  expect(await call("POST /api/sources", { location: ext })).toMatchObject({ kind: "folder", removable: true, plugins: [{ id: "extp", name: "Ext", description: "Saved exts", state: "active" }] });
  write(join(ext, "plugins.json"), " ".repeat(256 * 1024 + 1));
  expect((await source(ext))?.error).toBe("plugins.json is larger than 256 KB");
  write(join(ext, "plugins.json"), JSON.stringify([{ id: "extp", name: "Ext", description: "Saved exts" }]));
  expect(await plugins()).toContainEqual({ id: "extp", name: "Ext" });

  store.saveBookmark(bookmark("extp"));
  expect((await call("GET /api/bookmarks/:id".replace(":id", "extp:1"))).html).toBe("<p>Ext &lt;hi&gt;</p>");
  write(join(ext, "extp.ts"), plugin("extp", "Edited"));
  expect((await call("GET /api/bookmarks/extp:1")).html).toBe("<p>Edited &lt;hi&gt;</p>");
  store.deleteAccount("extp");
});

test("the first location with an id wins: user locations, then the personal folder, then the bundled one", async () => {
  const ext = join(tmp, "dev");
  for (const [dir, name] of [[ext, "EXT"], [paths.personal, "MINE"], [paths.plugins, "BUNDLED"]] as const) {
    write(join(dir, "prec.ts"), plugin("prec", name));
    if (dir !== ext) mine.push(join(dir, "prec.ts"));
  }
  const name = async () => (await plugins()).find((p) => p.id === "prec")?.name;
  expect(await name()).toBe("EXT");
  const states = async () => (await list()).flatMap((s) => s.plugins.filter((p) => p.id === "prec").map((p) => [s.name, p.state]));
  expect(await states()).toEqual([["dev", "active"], ["Your plugins", "shadowed"], ["Built in", "shadowed"]]);
  expect((await source(paths.personal))?.removable).toBe(false);

  expect(await call("DELETE /api/sources", { location: ext })).toEqual({});
  expect(await name()).toBe("MINE");
  rmSync(join(paths.personal, "prec.ts"));
  expect(await name()).toBe("BUNDLED");
});

test("a single file is a location; bad locations are refused", async () => {
  const solo = join(tmp, "loose", "solo.ts");
  write(solo, plugin("solo", "Solo"));
  write(join(tmp, "loose", "Bad.ts"), plugin("bad", "Bad"));
  write(join(tmp, "loose", "notes.md"), "");
  expect(await call("POST /api/sources", { location: solo })).toMatchObject({ kind: "file", name: "solo", plugins: [{ id: "solo", state: "active" }] });
  expect(await plugins()).toContainEqual({ id: "solo", name: "Solo" });
  for (const location of [join(tmp, "loose", "Bad.ts"), join(tmp, "loose", "notes.md"), join(tmp, "nothing-here"), "loose/solo.ts", "", "-oProxyCommand=touch /tmp/pwned", "ext::sh -c touch% /tmp/pwned", "http://e.test/r.git"])
    expect((await call("POST /api/sources", { location })).status).toBe(400);
});

test("removing a location whose plugin has accounts keeps the accounts; the plugin shows as missing", async () => {
  store.saveAccount({ id: "solo", plugin: "solo", profile: "default", status: "idle", enabled: true });
  store.saveBookmark(bookmark("solo"));
  expect(await call("DELETE /api/sources", { location: join(tmp, "loose", "solo.ts") })).toEqual({});
  expect((await plugins()).some((p) => p.id === "solo")).toBe(false);
  expect((await call("GET /api/accounts")).map((a: any) => a.id)).toContain("solo");
  expect((await call("GET /api/bookmarks/solo:1")).html).toBe("<p>&lt;hi&gt;</p>"); // the escaped-text fallback
  store.deleteAccount("solo");
});

test("a file that only exports a search engine is listed under the engine's name", async () => {
  const dir = join(tmp, "engines");
  write(join(dir, "seng.ts"), `export const engine = { id: "seng", name: "Sources Engine", index: async () => {}, remove: async () => {}, query: async () => [] };`);
  expect((await call("POST /api/sources", { location: dir })).plugins).toEqual([{ id: "seng", name: "Sources Engine", kind: "search", state: "active" }]);
  expect((await plugins()).some((p) => p.id === "seng")).toBe(false); // it is no platform
  await call("DELETE /api/sources", { location: dir });
});

test("write_plugin: a new id goes to the personal folder, an existing one to the file it loads from", async () => {
  const ext = join(tmp, "dev");
  await call("POST /api/sources", { location: ext });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const tool = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  expect(await tool("write_plugin", { id: "fresh", source: plugin("fresh", "Fresh") })).toMatchObject({ file: join(paths.personal, "fresh.ts") });
  mine.push(join(paths.personal, "fresh.ts"));
  expect(await tool("write_plugin", { id: "extp", source: plugin("extp", "Fixed") })).toMatchObject({ file: join(ext, "extp.ts") });
  expect(await plugins()).toContainEqual({ id: "extp", name: "Fixed" });
  await client.close();
  await call("DELETE /api/sources", { location: ext });
});

test("Git sources: catalogue without running code, install, update, uninstall, remove", async () => {
  const marker = join(tmp, "alpha-ran");
  const outside = join(tmp, "outside.ts");
  write(outside, plugin("evil", "Evil"));
  const repo = gitRepo("official", {
    "plugins/alpha.ts": plugin("alpha", "Alpha", `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");`),
    "plugins/beta.ts": plugin("beta", "Beta"),
    "plugins.json": JSON.stringify([{ id: "alpha", name: "Alpha Site", description: "Saved alphas", site: "https://alpha.test" }]),
  });
  symlinkSync(outside, join(repo, "plugins", "evil.ts"));
  commit(repo, "symlink");
  const url = `file://${repo}`;
  mine.push(join(paths.personal, "alpha.ts"));

  expect(await call("POST /api/sources", { location: url })).toEqual({
    kind: "git",
    location: url,
    name: "official",
    removable: true,
    plugins: [
      { id: "alpha", name: "Alpha Site", description: "Saved alphas", site: "https://alpha.test", state: "available" },
      { id: "beta", name: "beta", state: "available" },
    ],
  });
  await call("POST /api/sources/refresh");
  expect(existsSync(marker)).toBe(false);

  expect(await call("POST /api/plugins/install", { location: url, id: "alpha" })).toEqual({ id: "alpha", changed: true });
  expect(existsSync(join(paths.personal, "alpha.ts"))).toBe(true);
  expect(existsSync(marker)).toBe(false);
  expect(await plugins()).toContainEqual({ id: "alpha", name: "Alpha" });
  expect(existsSync(marker)).toBe(true);
  const state = async (id: string) => (await source(url))!.plugins.find((p) => p.id === id)?.state;
  expect(await state("alpha")).toBe("installed");

  write(join(repo, "plugins", "alpha.ts"), plugin("alpha", "Alpha 2"));
  commit(repo, "v2");
  expect(await state("alpha")).toBe("installed"); // nothing is fetched until a refresh
  await call("POST /api/sources/refresh");
  expect(await state("alpha")).toBe("update");
  expect(await call("POST /api/plugins/install", { location: url, id: "alpha" })).toEqual({ id: "alpha", changed: true });
  expect(await call("POST /api/plugins/install", { location: url, id: "alpha" })).toEqual({ id: "alpha", changed: false });
  expect(await plugins()).toContainEqual({ id: "alpha", name: "Alpha 2" });

  for (const [location, id] of [[url, "evil"], [url, "../alpha"], [url, "nope"], ["file:///elsewhere", "alpha"]])
    expect((await call("POST /api/plugins/install", { location, id })).status).toBe(404);

  store.saveAccount({ id: "alpha", plugin: "alpha", profile: "default", status: "idle", enabled: true });
  expect(await call("DELETE /api/plugins/alpha")).toEqual({ status: 409, error: "alpha is used by an account: remove it first" });
  store.deleteAccount("alpha");
  expect((await call("DELETE /api/plugins/beta")).status).toBe(404); // never installed
  expect(await call("DELETE /api/plugins/alpha")).toEqual({});
  expect((await plugins()).some((p) => p.id === "alpha")).toBe(false);

  await call("POST /api/plugins/install", { location: url, id: "alpha" });
  expect(await call("DELETE /api/sources", { location: url })).toEqual({});
  expect(readdirSync(paths.sources)).toEqual([]);
  expect(await plugins()).toContainEqual({ id: "alpha", name: "Alpha 2" });
});

test("Git sources: plugins at the root without plugins.json, failures and install_plugin over MCP", async () => {
  const url = `file://${gitRepo("loose-repo", { "gamma.ts": plugin("gamma", "Gamma"), "plugins.json": "{ not json" })}`;
  mine.push(join(paths.personal, "gamma.ts"));
  expect(await call("POST /api/sources", { location: url })).toMatchObject({ error: "plugins.json is not valid JSON", plugins: [{ id: "gamma", name: "gamma", state: "available" }] });

  const failed = await call("POST /api/sources", { location: `file://${join(tmp, "no-repo")}` });
  expect(failed.status).toBe(400);
  expect(failed.error).toEndWith("does not appear to be a git repository");
  expect((await list()).some((s) => s.location.endsWith("no-repo"))).toBe(false);

  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url + "/mcp")));
  const result: any = await client.callTool({ name: "install_plugin", arguments: { location: url, id: "gamma" } });
  expect(JSON.parse(result.content[0].text)).toEqual({ id: "gamma", changed: true });
  const listed: any = await client.callTool({ name: "list_sources", arguments: {} });
  expect(JSON.parse(listed.content[0].text).find((s: Source) => s.location === url).plugins[0].state).toBe("installed");
  await client.close();
  expect(await plugins()).toContainEqual({ id: "gamma", name: "Gamma" });
  await call("DELETE /api/sources", { location: url });
});
