import { expect, test } from "bun:test";
import type { Access, Account, Bookmark, Item, SyncContext } from "../src/contracts";
import { NeedsAuth } from "../src/contracts";
import { pluginFile } from "../src/plugins";
import { store } from "../src/store";
import { createSync } from "../src/sync";

type Feed = (ctx: SyncContext) => AsyncGenerator<Item>;
const feeds: Record<string, Feed> = ((globalThis as any).syncTestFeeds = {});

// One plugin file that plays whatever feed the test set for the account.
await Bun.write(
  pluginFile("sync-fake"),
  `export default { id: "sync-fake", name: "Fake", loginUrl: "about:blank", render: () => "",
     sync: (ctx) => globalThis.syncTestFeeds[ctx.account.id](ctx) };`,
);

const media: string[] = [];
const indexed: string[] = [];
const access = { withPage: (_id: string, fn: (page: any) => Promise<unknown>) => fn({}) } as unknown as Access;
const sync = createSync({
  access,
  media: { save: async (b: Bookmark) => void media.push(b.id) } as any,
  index: { upsert: async (b: Bookmark) => void indexed.push(b.id) } as any,
});

function account(id: string, patch: Partial<Account> = {}) {
  store.saveAccount({ id, plugin: "sync-fake", status: "idle", ...patch });
}

/** A feed of the given external ids, counting how many items were pulled. */
function feed(id: string, externalIds: string[], end?: Error) {
  const pulled = { count: 0 };
  feeds[id] = async function* (ctx) {
    ctx.log("page 1");
    for (const externalId of externalIds) {
      pulled.count++;
      yield { externalId, url: `https://x/${externalId}`, text: externalId };
    }
    if (end) throw end;
  };
  return pulled;
}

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
  expect(pulled.count).toBe(3 + 20);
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

test("test() is a dry run on the plugin file as it is now", async () => {
  const write = (version: string) =>
    Bun.write(
      pluginFile("sync-dry"),
      `export default { id: "sync-dry", name: "Dry", loginUrl: "about:blank", render: () => "",
         async *sync(ctx) { ctx.log("${version}"); for (let i = 0; i < 10; i++) yield { externalId: "${version}-" + i, url: "u", text: "t" }; } };`,
    );
  account("dry", { plugin: "sync-dry" });

  await write("v1");
  const first = await sync.test("dry");
  expect(first.items.map((i) => i.externalId)).toEqual(["v1-0", "v1-1", "v1-2", "v1-3", "v1-4"]);
  expect(first.log).toEqual(["v1"]);
  expect(first.error).toBeUndefined();
  expect(store.bookmarks({ accountId: "dry" })).toEqual([]);
  expect(store.account("dry")?.status).toBe("idle");

  await write("v2");
  expect((await sync.test("dry", 2)).items.map((i) => i.externalId)).toEqual(["v2-0", "v2-1"]);
});

test("start() resets stuck accounts and runs the due ones once", async () => {
  let tick = () => {};
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((fn: () => void) => (tick = fn)) as any;
  try {
    account("stuck", { status: "syncing", lastSyncedAt: new Date().toISOString() });
    account("due");
    const pulled = feed("due", ["x"]);
    feed("stuck", ["y"]);

    sync.start();
    expect(store.account("stuck")?.status).toBe("idle");
    await until(() => store.account("due")?.lastSyncedAt !== undefined);
    expect(externalIds("stuck")).toEqual([]);

    tick();
    await Bun.sleep(20);
    expect(pulled.count).toBe(1);
  } finally {
    globalThis.setInterval = realSetInterval;
  }
});
