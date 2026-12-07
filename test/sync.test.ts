import { expect, test } from "bun:test";
import type { Access, Account, Bookmark, Feed, Item, SyncContext } from "../src/contracts";
import { NeedsAuth } from "../src/contracts";
import { pluginFile } from "../src/plugins";
import { store } from "../src/store";
import { createSync } from "../src/sync";

type Fake = { feeds(ctx: SyncContext): Promise<Feed[]>; sync(ctx: SyncContext, feed: Feed): AsyncGenerator<Item> };
const fakes: Record<string, Fake> = ((globalThis as any).syncTestFakes = {});

// One plugin file that plays whatever feeds the test set for the account.
await Bun.write(
  pluginFile("sync-fake"),
  `export default { id: "sync-fake", name: "Fake", loginUrl: "about:blank", render: () => "",
     feeds: (ctx) => globalThis.syncTestFakes[ctx.account.id].feeds(ctx),
     sync: (ctx, feed) => globalThis.syncTestFakes[ctx.account.id].sync(ctx, feed) };`,
);

const media: string[] = [];
const indexed: string[] = [];
const profiles: string[] = [];
const access = { withPage: (profile: string, fn: (page: any) => Promise<unknown>) => (profiles.push(profile), fn({})) } as unknown as Access;
const sync = createSync({
  access,
  media: { save: async (b: Bookmark) => void media.push(b.id) } as any,
  index: { upsert: async (b: Bookmark) => void indexed.push(b.id) } as any,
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
  expect(pulled.Saved).toBe(3 + 20);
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
  expect(pulled).toEqual({ Bookmarks: 2 + 20, Likes: 1 + 20 });
  expect(store.bookmarks({ accountId: "two" })).toHaveLength(53);
  expect(collections("bn0")).toEqual(["Likes"]);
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
  const externalIdsPerFeed = (r: Awaited<ReturnType<typeof sync.test>>) => r.feeds.map((f) => [f.feed.name, f.items.map((i) => i.externalId)]);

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

    sync.start();
    expect(store.account("stuck")?.status).toBe("idle");
    await until(() => store.account("due")?.lastSyncedAt !== undefined);
    expect(externalIds("stuck")).toEqual([]);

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
