import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Source } from "./contracts";
import { paths } from "./paths";
import { activeFiles, filesIn, loadFile, locations, PLUGIN_ID } from "./plugins";
import { emit, store } from "./store";

/** Git sources every user starts with; the official repository goes here once it is public. */
export const DEFAULT_SOURCES: string[] = [];

const userLocations = () => store.setting<string[]>("locations", []);
const gitSources = () => store.setting<string[]>("sources", DEFAULT_SOURCES);
const installed = () => store.setting<Record<string, string>>("installed", {}); // plugin id → the Git source it was installed from

// The character after the scheme, and the first of an scp-style user, cannot be "-", so git never reads the URL as an option.
const GIT_URL = /^((https|ssh):\/\/\w|file:\/\/\/|\w[\w.-]*@\w[\w.-]*:)\S*$/;

const Described = z.array(z.object({ id: z.string(), name: z.string(), kind: z.literal("search").optional(), description: z.string().optional(), site: z.url({ protocol: /^https?$/ }).optional() }));

function fail(status: 400 | 404 | 409, message: string): never {
  throw new HTTPException(status, { message });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const nameOf = (location: string) => location.replace(/\/+$/, "").split(/[/:]/).pop()!.replace(/\.(git|ts)$/, "");
const cloneOf = (url: string) => join(paths.sources, `${nameOf(url).replace(/[^\w-]/g, "-")}-${Bun.hash(url).toString(36)}`);
const mine = (id: string) => join(paths.personal, `${id}.ts`);

/** A clone is untrusted, so a symlink in it must not lead a read outside it. */
function inside(root: string, file: string) {
  try {
    return realpathSync(file).startsWith(realpathSync(root) + sep) && statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Names from plugins.json at the root, so listing a catalogue never runs plugin code. A bad one leaves the ids as names and is the source's error. */
function described(root: string): { names: Map<string, z.infer<typeof Described>[number]>; error?: string } {
  const file = inside(root, join(root, "plugins.json")) ? join(root, "plugins.json") : join(root, "plugins/plugins.json");
  if (!inside(root, file)) return { names: new Map() };
  // Listing reads it on the server thread, so a huge one is refused unread.
  if (statSync(file).size > 256 * 1024) return { names: new Map(), error: "plugins.json is larger than 256 KB" };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { names: new Map(), error: "plugins.json is not valid JSON" };
  }
  const parsed = Described.safeParse(json);
  if (!parsed.success) return { names: new Map(), error: "plugins.json is not a list of { id, name } entries" };
  return { names: new Map(parsed.data.map((p) => [p.id, p])) };
}

/** Runs git without a shell or prompts: a private repository uses the user's SSH keys or credential helper, and a missing login fails at once. */
async function git(...args: string[]) {
  const proc = Bun.spawn(["git", ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 60_000 });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code === 0) return;
  if (proc.signalCode) fail(400, "Git gave no answer within a minute");
  const said = stderr.match(/^(?:fatal|error): (.+)$/m)?.[1] ?? `git exited with ${code}`;
  if (/terminal prompts disabled|Permission denied|Authentication failed|could not read Username/i.test(stderr))
    fail(400, `Git could not sign in to this repository: set up an SSH key or a credential helper for it (${said})`);
  fail(400, said);
}

/** Clones the source, or brings its clone to the remote's default branch. */
async function fetchSource(url: string) {
  const dir = cloneOf(url);
  if (existsSync(dir)) {
    await git("-C", dir, "fetch", "--depth", "1", "origin", "HEAD");
    return git("-C", dir, "reset", "--hard", "FETCH_HEAD");
  }
  await git("clone", "--depth", "1", "--", url, dir).catch((e) => {
    rmSync(dir, { recursive: true, force: true }); // a killed clone leaves a partial folder
    throw e;
  });
}

/** Folders and files in load order, then Git sources. errors: by Git URL, from a fetch that failed. */
export async function sources(errors = new Map<string, string>()): Promise<Source[]> {
  // A source without a clone yet (a default one, or one whose first fetch failed) is fetched when first listed.
  await Promise.all(gitSources().filter((url) => !existsSync(cloneOf(url))).map((url) => fetchSource(url).catch((e) => errors.set(url, message(e)))));
  const active = activeFiles();
  const loaded = new Map(await Promise.all([...active].map(async ([id, file]) => {
    const mod = await loadFile(file).catch(() => undefined);
    const entry = mod?.default ?? mod?.engine ?? mod?.reranker;
    return [id, { name: entry?.name, kind: entry && !mod?.default ? "search" as const : undefined }] as const;
  })));
  const record = installed();

  const local = locations().map((location): Source => {
    const { names, error } = described(location);
    return {
      kind: location.endsWith(".ts") ? "file" : "folder",
      location,
      name: location === paths.personal ? "Your plugins" : location === paths.otaPlugins ? "Live updates" : location === paths.plugins ? "Built in" : nameOf(location),
      removable: userLocations().includes(location),
      error: existsSync(location) ? error : "Not found",
      plugins: [...filesIn(location)].map(([id, file]) => ({
        ...(active.get(id) === file ? loaded.get(id) : {}),
        ...names.get(id),
        id,
        name: names.get(id)?.name ?? loaded.get(id)?.name ?? id,
        state: active.get(id) === file ? "active" : "shadowed",
      })),
    };
  });

  const remote = gitSources().map((url): Source => {
    const dir = cloneOf(url);
    const { names, error } = described(dir);
    const plugins = [...filesIn(dir)].filter(([, file]) => inside(dir, file));
    return {
      kind: "git",
      location: url,
      name: nameOf(url),
      removable: true,
      error: errors.get(url) ?? error,
      plugins: plugins.map(([id, file]) => ({
        ...names.get(id),
        id,
        name: names.get(id)?.name ?? id,
        state: record[id] !== url || !existsSync(mine(id)) ? "available" : readFileSync(file).equals(readFileSync(mine(id))) ? "installed" : "update",
      })),
    };
  });
  return [...local, ...remote];
}

/** An absolute path (folder or .ts file) becomes a live location; anything else must be a Git URL, and is cloned. */
export async function addSource(input: string): Promise<Source> {
  let location = input.trim().replace(/^~(?=\/)/, homedir());
  if (isAbsolute(location)) {
    location = resolve(location);
    const stat = statSync(location, { throwIfNoEntry: false });
    if (!stat) fail(400, `Nothing at ${location}`);
    if (!stat.isDirectory() && !(location.endsWith(".ts") && PLUGIN_ID.test(basename(location, ".ts"))))
      fail(400, "A plugin file is a .ts file named by its id, like x.ts");
    if (!locations().includes(location)) {
      store.setSetting("locations", [...userLocations(), location]);
      emit({ type: "plugins" });
    }
  } else {
    if (!GIT_URL.test(location)) fail(400, "Enter an absolute path, or a Git URL (https, ssh or file)");
    if (!gitSources().includes(location)) {
      await fetchSource(location);
      store.setSetting("sources", [...gitSources(), location]);
    }
  }
  return (await sources()).find((s) => s.location === location)!;
}

/** Plugins installed from a Git source stay installed. */
export function removeSource(location: string) {
  if (userLocations().includes(location)) {
    store.setSetting("locations", userLocations().filter((l) => l !== location));
    emit({ type: "plugins" });
  } else if (gitSources().includes(location)) {
    store.setSetting("sources", gitSources().filter((url) => url !== location));
    rmSync(cloneOf(location), { recursive: true, force: true });
  } else fail(404, `Not a source you added: ${location}`);
}

export async function refresh() {
  const errors = new Map<string, string>();
  await Promise.all(gitSources().map((url) => fetchSource(url).catch((e) => errors.set(url, message(e)))));
  return sources(errors);
}

/** Copies a Git source's plugin into the personal folder; installing again updates it. changed: the file was new or differed. */
export function install(url: string, id: string) {
  if (!gitSources().includes(url)) fail(404, `Not a Git source: ${url}`);
  const dir = cloneOf(url);
  const from = filesIn(dir).get(id); // only valid ids are listed, so id cannot carry a path
  if (!from || !inside(dir, from)) fail(404, `${nameOf(url)} has no plugin ${id}`);
  const source = readFileSync(from);
  if (existsSync(mine(id)) && installed()[id] !== url) fail(409, `Your plugins already has ${id}, not installed from ${nameOf(url)}: rename or delete yours first`);
  const changed = !existsSync(mine(id)) || !readFileSync(mine(id)).equals(source);
  if (changed) writeFileSync(mine(id), source);
  store.setSetting("installed", { ...installed(), [id]: url });
  return { id, changed };
}

/** Only a plugin installed from a Git source, and only while no account syncs with it. */
export function uninstall(id: string) {
  const record = installed();
  if (!Object.hasOwn(record, id)) fail(404, `${id} was not installed from a Git source`);
  const using = store.accounts().filter((a) => a.plugin === id).length;
  if (using) fail(409, `${id} is used by ${using === 1 ? "an account" : `${using} accounts`}: remove ${using === 1 ? "it" : "them"} first`);
  rmSync(mine(id), { force: true });
  delete record[id];
  store.setSetting("installed", record);
}
