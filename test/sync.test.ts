import { expect, setSystemTime, test } from "bun:test";
import type { Access, Account, Bookmark, Feed, Item, SyncContext } from "../src/contracts";
import { NeedsAuth } from "../src/contracts";
import { pluginFile } from "../src/plugins";
import { store, subscribe } from "../src/store";
import { createSync } from "../src/sync";

type Fake = { feeds(ctx: SyncContext): Promise<Feed[]>; sync(ctx: SyncContext, feed: Feed): AsyncGenerator<Item>; fetch?(ctx: SyncContext, url: URL): Promise<Item | undefined> };
const fakes: Record<string, Fake> = ((globalThis as any).syncTestFakes = {});

// One plugin file that plays whatever feeds the test set for the account.
await Bun.write(
  pluginFile("sync-fake"),
  `export default { id: "sync-fake", name: "Fake", loginUrl: "about:blank", render: () => "",
     settings: [{ key: "depth", label: "Depth", type: "select", default: "short", options: [{value:"short", label:"Short"}, {value:"full", label:"Full"}] }],
     feeds: (ctx) => globalThis.syncTestFakes[ctx.account.id].feeds(ctx),
     sync: (ctx, feed) => globalThis.syncTestFakes[ctx.account.id].sync(ctx, feed),
     fetch: (ctx, url) => globalThis.syncTestFakes[ctx.account.id].fetch(ctx, url) };`,
);

const media: string[] = [];
const indexed: string[] = [];
const profiles: string[] = [];
const access = { withPage: (profile: string, fn: (page: any) => Promise<unknown>) => (profiles.push(profile), fn({})) } as unknown as Access;
const sync = createSync({
  access,
  media: { save: async (b: Bookmark) => void media.push(b.id) } as any,
  index: { upsert: async (b: Bookmark) => void indexed.push(b.id) } as any,
  pauseMs: 0,
});

function account(id: string, patch: Partial<Account> = {}) {
  store.saveAccount({ id, plugin: "sync-fake", profile: id, status: "idle", enabled: true, ...patch });
}

/** Feeds named by the keys of lists, looked up when the run starts, counting how many items each one pulled. */
function feeds(id: string, lists: Record<string, string[]>, end?: Error) {
  const pulled: Record<string, number> = {};
  fakes[id] = {
    async feeds() {
      await Bun.sleep(1); // like a plugin reading playlists off the page
      return Object.keys(lists).map((name) => ({ id: name.toLowerCase(), name }));
    },
    async *sync(ctx, feed) {
      ctx.log("page 1");
      for (const externalId of lists[feed.name]!) {
        pulled[feed.name] = (pulled[feed.name] ?? 0) + 1;
        yield { externalId, url: `https://x/${externalId}`, text: externalId };
      }
      if (end) throw end;
    },
  };
  return pulled;
}
const feed = (id: string, externalIds: string[], end?: Error) => feeds(id, { Saved: externalIds }, end);

const ids = (n: number, prefix = "p") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const externalIds = (accountId: string) => store.bookmarks({ accountId }).map((b) => b.externalId);

async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5);
  expect(ok()).toBe(true);
}

test("first sync stores the whole feed in order; the next one is incremental", async () => {
  account("inc");
  feed("inc", ids(100));
  await sync.run("inc");

  expect(externalIds("inc")).toEqual(ids(100));
  await until(() => media.filter((id) => id.startsWith("inc:")).length === 100);
  await until(() => indexed.filter((id) => id.startsWith("inc:")).length === 100);
  expect(store.account("inc")).toMatchObject({ status: "idle", lastSyncedAt: expect.any(String) });
  expect(sync.log("inc")).toContain("page 1");

  const pulled = feed("inc", [...ids(3, "n"), ...ids(100)]);
  await sync.run("inc");
  expect(externalIds("inc")).toEqual([...ids(3, "n"), ...ids(100)]);
  expect(pulled.Saved).toBe(3 + 10);
});

test("a plugin's settings reach its sync: the declared defaults with the stored values over them", async () => {
  account("set");
  store.setSetting("settings:sync-fake", { depth: "full" });
  let seen: SyncContext["settings"] | undefined;
  fakes.set = { feeds: async (ctx) => ((seen = ctx.settings), []), async *sync() {} };
  await sync.run("set");
  expect(seen).toEqual({ depth: "full" });
});

test("syncs on the account's profile, and stores nothing once the account is deleted mid-run", async () => {
  account("gone", { profile: "shared" });
  fakes.gone = {
    feeds: async () => [{ id: "saved", name: "Saved" }],
    async *sync() {
      yield { externalId: "g0", url: "u", text: "t" };
      store.deleteAccount("gone");
      yield { externalId: "g1", url: "u", text: "t" };
    },
  };
  await sync.run("gone");
  expect(profiles.at(-1)).toBe("shared");
  expect(store.bookmarks({ accountId: "gone" })).toEqual([]);
});

test("a first walk cut short resumes past its known items; only a walked feed stops on them", async () => {
  account("cut");
  let fail = true;
  let pulled = 0;
  fakes.cut = {
    feeds: async () => [{ id: "saved", name: "Saved" }],
    async *sync() {
      for (const [i, externalId] of ids(25).entries()) {
        if (fail && i === 20) throw new Error("interrupted");
        pulled++;
        yield { externalId, url: "u", text: "t" };
      }
    },
  };
  await sync.run("cut");
  expect(store.account("cut")?.lastError).toContain("interrupted");
  fail = false;
  await sync.run("cut");
  expect(externalIds("cut")).toHaveLength(25);
  expect(store.account("cut")?.lastError).toBeUndefined();
  expect(store.account("cut")?.feedsDone).toEqual(["saved"]);
  pulled = 0;
  await sync.run("cut");
  expect(pulled).toBe(10);
});

test("a run never writes to a new account given its deleted account's id", async () => {
  account("re", { uid: "old" });
  fakes.re = {
    feeds: async () => [{ id: "saved", name: "Saved" }],
    async *sync() {
      yield { externalId: "r0", url: "u", text: "t" };
      store.deleteAccount("re");
      account("re", { uid: "new", status: "needs_auth" });
      yield { externalId: "r1", url: "u", text: "t" };
    },
  };
  await sync.run("re");
  expect(externalIds("re")).toEqual([]);
  expect(store.account("re")).toEqual({ id: "re", plugin: "sync-fake", profile: "re", status: "needs_auth", enabled: true, uid: "new" });
});

test("indexing and media queued for a deleted account's bookmarks write nothing back", async () => {
  const gate = Promise.withResolvers<void>();
  const written: string[] = [];
  const gated = createSync({
    access,
    media: { save: async (b: Bookmark) => (written.push(`media ${b.id}`), gate.promise) } as any,
    index: { upsert: async (b: Bookmark) => (written.push(`index ${b.id}`), gate.promise) } as any,
  });
  account("del");
  feed("del", ids(5));
  await gated.run("del");
  store.deleteAccount("del");
  gate.resolve();
  await Bun.sleep(20);
  expect(written).toEqual(["media del:p0", "index del:p0"]);
});

test("a post in two feeds is one bookmark in both collections; each feed stops on its own known items", async () => {
  account("two");
  const shared = ids(30, "s");
  feeds("two", { Bookmarks: [...ids(10, "a"), ...shared], Likes: [...shared, ...ids(10, "b")] });
  await sync.run("two");

  const collections = (externalId: string) => store.bookmark(`two:${externalId}`)?.collections;
  expect(store.bookmarks({ accountId: "two" })).toHaveLength(50);
  expect(collections("s0")).toEqual(["Bookmarks", "Likes"]);
  expect(collections("s29")).toEqual(["Bookmarks", "Likes"]);
  expect(collections("a0")).toEqual(["Bookmarks"]);
  expect(collections("b9")).toEqual(["Likes"]);

  const pulled = feeds("two", { Bookmarks: ["an0", "an1", ...ids(10, "a"), ...shared], Likes: ["bn0", ...shared, ...ids(10, "b")] });
  await sync.run("two");
  expect(pulled).toEqual({ Bookmarks: 2 + 10, Likes: 1 + 10 });
  expect(store.bookmarks({ accountId: "two" })).toHaveLength(53);
  expect(collections("bn0")).toEqual(["Likes"]);

  const deep = feeds("two", { Bookmarks: [...ids(10, "a"), "buried"], Likes: ["elsewhere"] });
  await sync.run("two", { feed: "bookmarks" });
  expect(deep).toEqual({ Bookmarks: 11 });
  expect(collections("buried")).toEqual(["Bookmarks"]);

  const history = feeds("two", { Bookmarks: [...ids(10, "a"), "older"], Likes: [...shared, "old-like"] });
  await sync.run("two", {});
  expect(history).toEqual({ Bookmarks: 11, Likes: 31 });
  expect(collections("older")).toEqual(["Bookmarks"]);
  expect(collections("old-like")).toEqual(["Likes"]);
});

test("a feed found at run time adds its name and keeps the note, tags and saved media", async () => {
  account("keep");
  const lists: Record<string, string[]> = { Saved: ["k"] };
  feeds("keep", lists);
  await sync.run("keep");

  const edited: Bookmark = {
    ...store.bookmark("keep:k")!,
    note: "read later",
    tags: ["ui"],
    attachments: [{ type: "image", url: "https://x/k.jpg", path: "keep/k.jpg", bytes: 3 }],
  };
  store.saveBookmark(edited);
  lists["Watch later"] = ["k"];
  await sync.run("keep");
  expect(store.bookmark("keep:k")).toEqual({ ...edited, collections: ["Saved", "Watch later"] });
});

test("the feed list is on the account before any item; feeds switched off are skipped, even mid-run, and keep their bookmarks", async () => {
  account("lists");
  const lists = { Bookmarks: ["b"], Likes: ["l"], Later: ["w"] };
  /** Plays the lists, calling before() as each feed starts. */
  const play = (before: (feed: Feed) => void) => {
    const pulled = feeds("lists", lists);
    const { sync: pull } = fakes.lists!;
    fakes.lists!.sync = (ctx, feed) => {
      before(feed);
      return pull(ctx, feed);
    };
    return pulled;
  };

  let atFirstFeed: unknown;
  play(() => (atFirstFeed ??= { feeds: store.account("lists")?.feeds, stored: externalIds("lists") }));
  await sync.run("lists");
  const all = [{ id: "bookmarks", name: "Bookmarks" }, { id: "likes", name: "Likes" }, { id: "later", name: "Later" }];
  expect(atFirstFeed).toEqual({ feeds: all, stored: [] });
  expect(externalIds("lists").sort()).toEqual(["b", "l", "w"]);

  store.updateAccount("lists", { feedsOff: ["likes"] });
  const pulled = play((feed) => {
    if (feed.id === "bookmarks") store.updateAccount("lists", { feedsOff: ["likes", "later"] });
  });
  await sync.run("lists");
  expect(pulled).toEqual({ Bookmarks: 1 });
  expect(sync.log("lists")).toEqual(expect.arrayContaining(["feed Likes: off, skipped", "feed Later: off, skipped"]));
  expect(externalIds("lists").sort()).toEqual(["b", "l", "w"]);
  expect(store.account("lists")).toMatchObject({ status: "idle", feeds: all, feedsOff: ["likes", "later"] });

  expect((await sync.test("lists")).feeds.map((f) => f.feed.id)).toEqual(["bookmarks", "likes", "later"]);
});

test("NeedsAuth sets needs_auth", async () => {
  account("auth");
  feed("auth", [], new NeedsAuth("logged out"));
  await sync.run("auth");
  expect(store.account("auth")?.status).toBe("needs_auth");
});

test("errors keep stored items and pause on the third failure in a row", async () => {
  account("broken");
  feed("broken", ["a", "b"], new Error("selector gone"));

  await sync.run("broken");
  expect(store.account("broken")).toMatchObject({ status: "idle", lastError: expect.stringContaining("selector gone") });
  expect(externalIds("broken")).toEqual(["a", "b"]);

  await sync.run("broken");
  expect(store.account("broken")?.status).toBe("idle");
  await sync.run("broken");
  expect(store.account("broken")?.status).toBe("paused");

  feed("broken", ["c", "a", "b"]);
  await sync.run("broken");
  expect(store.account("broken")?.status).toBe("idle");
  expect(store.account("broken")?.lastError).toBeUndefined();
  expect(externalIds("broken")).toEqual(["c", "a", "b"]);
});

test("test() is a dry run per feed on the plugin file as it is now", async () => {
  const write = (version: string) =>
    Bun.write(
      pluginFile("sync-dry"),
      `export default { id: "sync-dry", name: "Dry", loginUrl: "about:blank", render: () => "",
         feeds: () => [{ id: "a", name: "A" }, { id: "b", name: "B" }],
         async *sync(ctx, feed) { ctx.log("${version} " + feed.id); for (let i = 0; i < 10; i++) yield { externalId: "${version}-" + feed.id + i, url: "u", text: "t" }; } };`,
    );
  account("dry", { plugin: "sync-dry" });
  const externalIdsPerFeed = (r: Awaited<ReturnType<typeof sync.test>>) => r.feeds.map((f) => [f.feed.name, f.items.map((i) => "handoff" in i ? i.url : i.externalId)]);

  await write("v1");
  const first = await sync.test("dry", 3);
  expect(externalIdsPerFeed(first)).toEqual([["A", ["v1-a0", "v1-a1", "v1-a2"]], ["B", ["v1-b0", "v1-b1", "v1-b2"]]]);
  expect(first.log).toEqual(["v1 a", "v1 b"]);
  expect(first.error).toBeUndefined();
  expect(store.bookmarks({ accountId: "dry" })).toEqual([]);
  expect(store.account("dry")?.status).toBe("idle");

  await write("v2");
  expect(externalIdsPerFeed(await sync.test("dry", 1))).toEqual([["A", ["v2-a0"]], ["B", ["v2-b0"]]]);
});

test("start() resets stuck accounts and runs the due, enabled ones once", async () => {
  let tick = () => {};
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((fn: () => void) => (tick = fn)) as any;
  try {
    account("stuck", { status: "syncing", lastSyncedAt: new Date().toISOString() });
    account("due");
    account("off", { enabled: false });
    const pulled = feed("due", ["x"]);
    feed("stuck", ["y"]);
    feed("off", ["z"]);
    const feedList = [{ id: "saved", name: "Saved" }, { id: "likes", name: "Likes" }];
    account("synced", { lastSyncedAt: new Date().toISOString(), feeds: feedList, feedsOff: ["likes"] });
    account("failed", { lastSyncedAt: new Date().toISOString(), lastError: "interrupted", feeds: feedList });

    sync.start();
    // Libraries from before feedsDone: only a last sync that succeeded counts as walked, and not its feeds that were off.
    expect(store.account("synced")?.feedsDone).toEqual(["saved"]);
    expect(store.account("failed")?.feedsDone).toBeUndefined();
    expect(store.account("stuck")?.status).toBe("idle");
    await until(() => store.account("due")?.lastSyncedAt !== undefined);
    expect(externalIds("stuck")).toEqual([]);

    const due = store.account("due")!.nextSyncAt!;
    expect(due).toBeGreaterThanOrEqual(Date.parse(store.account("due")!.lastSyncedAt!) + 86_400_000);
    expect(new Date(due).getHours()).toBeGreaterThanOrEqual(8);
    expect(new Date(due).getHours()).toBeLessThan(18);
    tick();
    await Bun.sleep(20);
    expect(pulled.Saved).toBe(1);
    expect(externalIds("off")).toEqual([]);
    await sync.run("off");
    expect(externalIds("off")).toEqual(["z"]);
  } finally {
    globalThis.setInterval = realSetInterval;
  }
});

/** n partial posts, newest first; fetch(externalId) completes one. Returns the externalIds fetched, in order. */
function partialFeed(id: string, n: number, fetch: (externalId: string) => Promise<Item | undefined>) {
  const fetched: string[] = [];
  fakes[id] = {
    feeds: async () => [{ id: "saved", name: "Saved" }],
    async *sync() {
      for (const externalId of ids(n)) yield { externalId, url: `https://x/${externalId}`, text: externalId, partial: true };
    },
    fetch: async (_ctx, url) => fetch(url.pathname.slice(1)).finally(() => fetched.push(url.pathname.slice(1))),
  };
  return fetched;
}
const complete = async (externalId: string): Promise<Item> => ({ externalId, url: `https://x/${externalId}`, text: `${externalId} in full` });
const partial = (accountId: string) => store.bookmarks({ accountId, partial: true }).length;

test("with full on, each sync completes partial posts newest saved first, 40 a run, keeping the user's edits", async () => {
  account("full");
  let fetched = partialFeed("full", 45, complete);
  await sync.run("full");
  expect(fetched).toEqual([]);
  expect(partial("full")).toBe(45);

  const edited = { ...store.bookmark("full:p0")!, tags: ["ui"], note: "read later" };
  store.saveBookmark(edited);
  store.updateAccount("full", { full: true });
  await sync.run("full");
  expect(fetched).toEqual(ids(40));
  expect(sync.log("full")).toContain("40 completed, 5 left");
  const { partial: _, ...kept } = edited;
  expect(store.bookmark("full:p0")).toEqual({ ...kept, text: "p0 in full" });

  fetched = partialFeed("full", 45, async (externalId) => (externalId === "p44" ? undefined : complete(externalId)));
  await sync.run("full");
  expect(fetched).toEqual(ids(45).slice(40));
  expect(store.bookmark("full:p44")).toEqual(expect.objectContaining({ text: "p44" })); // deleted: kept as it was
  expect(partial("full")).toBe(0); // and not retried
  expect(sync.log("full")).toContain("5 completed, 0 left");
});

test("the pass stops when switched off, after 3 failures in a row without pausing, and on NeedsAuth", async () => {
  account("stop", { full: true });
  let fetched = partialFeed("stop", 10, async (externalId) => {
    store.updateAccount("stop", { full: false });
    return complete(externalId);
  });
  await sync.run("stop");
  expect(fetched).toEqual(["p0"]);

  store.updateAccount("stop", { full: true });
  for (let run = 0; run < 3; run++) {
    fetched = partialFeed("stop", 10, async () => {
      throw new Error("selector gone");
    });
    await sync.run("stop");
    expect(fetched).toEqual(["p1", "p2", "p3"]);
  }
  expect(store.account("stop")?.status).toBe("idle");
  expect(store.account("stop")?.lastError).toBeUndefined();
  expect(sync.log("stop")).toContain("0 completed, 9 left");

  fetched = partialFeed("stop", 10, async () => {
    throw new NeedsAuth("logged out");
  });
  await sync.run("stop");
  expect(fetched).toEqual(["p1"]);
  expect(store.account("stop")?.status).toBe("needs_auth");
});

/** n posts; after(i) runs once the i-th has been taken. */
function stepFeed(id: string, n: number, after: (i: number) => void | Promise<void>) {
  fakes[id] = {
    feeds: async () => [{ id: "saved", name: "Saved" }],
    async *sync() {
      for (const [i, externalId] of ids(n).entries()) {
        yield { externalId, url: `https://x/${externalId}`, text: externalId };
        await after(i);
      }
    },
  };
}

test("cancel stops at the next item, keeps what is stored, and is no failure; the next run carries on", async () => {
  account("cancel");
  for (let run = 0; run < 3; run++) {
    stepFeed("cancel", 10, (i) => void (i === 2 && sync.cancel("cancel")));
    await sync.run("cancel");
    expect(sync.log("cancel")).toContain("cancelled");
  }
  expect(externalIds("cancel")).toEqual(ids(3));
  expect(store.account("cancel")).toMatchObject({ status: "idle" });
  expect(store.account("cancel")?.lastSyncedAt).toBeUndefined();
  expect(store.account("cancel")?.feedsDone).toBeUndefined();

  stepFeed("cancel", 10, () => {});
  await sync.run("cancel");
  expect(externalIds("cancel").sort()).toEqual(ids(10));
  expect(store.account("cancel")?.lastSyncedAt).toEqual(expect.any(String));
});

test("cancel stops a run before its first item and stops the completion pass at the next post", async () => {
  account("first");
  account("waiting");
  let release = () => {};
  stepFeed("first", 1, () => new Promise<void>((done) => (release = done)));
  feed("waiting", ["w"]);
  const first = sync.run("first");
  const waiting = sync.run("waiting");
  sync.cancel("waiting");
  sync.cancel("idle-account"); // not running: nothing happens
  await Bun.sleep(5);
  release();
  await Promise.all([first, waiting]);
  expect(externalIds("first")).toEqual(["p0"]);
  expect(externalIds("waiting")).toEqual([]);
  expect(store.account("waiting")?.status).toBe("idle");

  account("pass", { full: true });
  const fetched = partialFeed("pass", 5, async (externalId) => {
    sync.cancel("pass");
    return complete(externalId);
  });
  await sync.run("pass");
  expect(fetched).toEqual(["p0"]);
  expect(sync.log("pass")).toContain("cancelled");
  expect(store.account("pass")).toMatchObject({ status: "idle", lastSyncedAt: expect.any(String) });
});

test("progress rides on account events about once a second and is gone after the run", async () => {
  account("prog");
  const seen: unknown[] = [];
  const unsubscribe = subscribe((e) => void (e.type === "account" && e.account.id === "prog" && seen.push(e.account.progress)));
  stepFeed("prog", 20, (i) => void (i === 9 && setSystemTime(new Date(Date.now() + 1_500))));
  try {
    await sync.run("prog");
  } finally {
    setSystemTime();
    unsubscribe();
  }
  // Other updates in between carry the last progress along until the run clears it.
  const changes = seen.filter((p, i) => p && JSON.stringify(p) !== JSON.stringify(seen[i - 1]));
  expect(changes).toEqual([{ feed: "Saved", seen: 0, fresh: 0 }, { feed: "Saved", seen: 11, fresh: 10 }]);
  expect(seen.at(-1)).toBeUndefined();
  expect(store.account("prog")?.progress).toBeUndefined();
});

test("accounts sync side by side: the second finishes while the first is still running", async () => {
  account("long");
  account("short");
  let release!: () => void;
  stepFeed("long", 1, () => new Promise<void>((done) => (release = done)));
  feed("short", ["s"]);
  const long = sync.run("long");
  await sync.run("short");
  expect(externalIds("short")).toEqual(["s"]);
  expect(store.account("long")?.status).toBe("syncing");
  await until(() => !!release);
  release();
  await long;
  expect(externalIds("long")).toEqual(["p0"]);
});
