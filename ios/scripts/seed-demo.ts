// Fills a Bookmarkio sync server with a demo library for trying the iOS app and taking screenshots: the welcome's
// sample posts, 64 links with long, empty, emoji and right-to-left titles, tags, an archive, and pages in folders.
//   bun ios/scripts/seed-demo.ts                         (http://127.0.0.1:4786, demo@example.com / demo-password-123)
//   BOOKMARKIO_SERVER=... BOOKMARKIO_EMAIL=... BOOKMARKIO_PASSWORD=... bun ios/scripts/seed-demo.ts
// Use a throwaway server: it adds to whatever library the account has. Prints the session token for ios/web/preview.ts.
import { resolve } from "node:path";

const S = process.env.BOOKMARKIO_SERVER ?? "http://127.0.0.1:4786";
const email = process.env.BOOKMARKIO_EMAIL ?? "demo@example.com";
const password = process.env.BOOKMARKIO_PASSWORD ?? "demo-password-123";
const samples = await Bun.file(resolve(import.meta.dir, "../../src/samples.json")).json();
const signIn = (path: string, body: object) => fetch(S + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
let auth = await signIn("/v1/register", { email, password, name: "Demo", device: "Demo seed" });
if (!auth.token) auth = await signIn("/v1/login", { email, password, device: "Demo seed" });
if (!auth.token) throw new Error(`Couldn't sign in to ${S}: ${auth.error ?? "no token"}`);
const call = async (method: string, path: string, body?: object | Uint8Array<ArrayBuffer>) => {
  const r = await fetch(S + path, { method, headers: { authorization: "Bearer " + auth.token, "content-type": "application/json" }, body: body instanceof Uint8Array ? body : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r;
};
// Hybrid clock stamps in milliseconds, so edits made later in the app win over the seed.
let clock = Date.now() - 60_000;
const stamp = () => String(clock++).padStart(16, "0") + "-" + crypto.randomUUID();
const changes: any[] = [];
const put = (id: string, f: Record<string, unknown>) => { for (const [field, value] of Object.entries(f)) changes.push({ entity: "bookmark", id, field, value, stamp: stamp() }); };
const day = 86400_000;
samples.forEach((b: any, i: number) => {
  const id = `${b.plugin}-acct:${b.externalId}`;
  put(id, { $alive: true, plugin: b.plugin, accountId: `${b.plugin}-acct`, externalId: b.externalId, url: b.url, text: b.text ?? "", title: b.title ?? null, author: b.author ?? null, createdAt: b.createdAt ?? null, savedAt: new Date(Date.now() - i * 3600_000).toISOString(), meta: b.meta ?? {}, attachments: b.attachments ?? [], ["tag:" + ["design", "research", "watch later", "to read", "ideas"][i % 5]]: true });
  // A transcript, so a video post shows one and search can land on a moment in it.
  if (b.plugin === "youtube") put(id, { transcript: [
    { start: 0, text: "Today we're looking at a fast erosion filter for terrain." },
    { start: 14, text: "Real erosion simulates water flowing downhill for thousands of steps." },
    { start: 95, text: "This filter gets a similar look in a single pass over the heightmap." },
    { start: 754, text: "The trick is to carve gullies along the slope with a noise pattern." },
    { start: 1210, text: "Thanks for watching, the shader is linked below." },
  ] });
});
// Untagged near-copies of tagged samples, so there are tags to suggest.
[...samples, samples[3]].forEach((b: any, i: number) => {
  put(`${b.plugin}-acct:similar-${i}`, { $alive: true, plugin: b.plugin, accountId: `${b.plugin}-acct`, externalId: `similar-${i}`, url: b.url, text: b.text ?? "", title: b.title ? `More on ${b.title}` : null, author: b.author ?? null, savedAt: new Date(Date.now() - (i + 1) * day).toISOString(), meta: b.meta ?? {}, attachments: [] });
});
// Platform folders: a filing is [account, platform, collection, folder path].
for (const [plugin, names] of [["x", ["Bookmarks", "Likes"]], ["youtube", ["Watch later", "Liked videos"]]] as const)
  samples.filter((b: any) => b.plugin === plugin).forEach((b: any, i: number) => put(`${plugin}-acct:${b.externalId}`, { [`filing:${JSON.stringify([`${plugin}-acct`, plugin, names[i % 2], []])}`]: true }));
// A post with a picture of its own, so there is a thumbnail served from /media.
const image = await Bun.file(resolve(import.meta.dir, "../../sync-server/web/icon-512.png")).bytes();
const sha256 = new Bun.CryptoHasher("sha256").update(image).digest("hex");
await call("PUT", `/v1/blobs/${sha256}`, image);
put("web-acct:picture", { $alive: true, plugin: "web", accountId: "web-acct", externalId: "picture", url: "https://example.org/picture", title: "A saved picture", text: "", savedAt: new Date().toISOString(), meta: {}, attachments: [{ type: "image", sha256 }] });
const sites = [
  ["Designing calm software: notes on slowness, attention and interfaces that wait for you", "craigmod.com", "Craig Mod"],
  ["Tailscale: how NAT traversal works", "tailscale.com", "David Anderson"],
  ["Yjs: shared editing without a central server, explained with diagrams and a few too many footnotes about vector clocks and tombstones", "docs.yjs.dev", null],
  ["SwiftUI navigation in iOS 26", "developer.apple.com", "Apple"],
  ["حبر على ورق: مقالة عن الكتابة بالعربية", "example.org", "مريم"],
  ["Supercalifragilisticexpialidocious-and-a-very-long-unbroken-token-that-should-wrap-or-truncate-cleanly-without-breaking-the-row", "longwords.example", null],
  ["🍜 The best ramen in Melbourne (2026 edition) 🍜", "broadsheet.com.au", "Broadsheet"],
  ["", "untitled.example", null],
  ["CRDTs: the hard parts", "martin.kleppmann.com", "Martin Kleppmann"],
  ["Local-first software: you own your data, in spite of the cloud", "inkandswitch.com", "Ink & Switch"],
];
for (let i = 0; i < 64; i++) {
  const [title, host, author] = sites[i % sites.length]!;
  const id = `web-acct:item-${i}`;
  put(id, { $alive: true, plugin: "web", accountId: "web-acct", externalId: `item-${i}`, url: `https://${host}/post/${i}`, text: i % 3 ? "A short description of the page that was saved, long enough to wrap onto a second line in the list and maybe a third one if the screen is narrow." : "", title: title || null, author, savedAt: new Date(Date.now() - (i + 6) * day / 3).toISOString(), meta: {}, attachments: [], ...(i % 4 === 0 ? { "tag:to read": true } : {}), ...(i % 7 === 0 ? { archived: true } : {}) });
}
for (let at = 0; at < changes.length; at += 200) await call("POST", "/v1/exchange", { cursor: 0, changes: changes.slice(at, at + 200) });
for (const [name, color, icon] of [["design", "pink", "palette"], ["research", "blue", "flask-conical"], ["watch later", "red", "clock"], ["to read", "green", "book-open"], ["ideas", "yellow", "lightbulb"]])
  await call("PUT", `/api/tags/${encodeURIComponent(name!)}`, { color, icon });
const page = async (body: any) => (await call("POST", "/api/pages", body)).json();
const folder = await page({ kind: "folder", title: "Projects" });
await page({ parentId: folder.id, title: "Bookmarkio iOS", icon: "📱", markdown: "## Goals\n\n- Native navigation, lists and sheets\n- The desktop editor for pages\n- [ ] Share sheet saving\n- [x] Connect over Tailscale\n\n> Feels like Bookmarkio, works like iOS.\n\nSome **bold**, some *italic*, and `code`.\n" });
await page({ parentId: folder.id, title: "A page with a really long title that goes on and on to check how the navigation bar and the list row handle it", markdown: "Short body." });
await page({ title: "Reading list", icon: "📚", markdown: "1. Local-first software\n2. CRDTs: the hard parts\n3. How NAT traversal works\n" });
await page({ title: "", markdown: "An untitled page with only a body." });
await page({ title: "Trip to Kyoto 🇯🇵", icon: "✈️", markdown: "| Day | Plan |\n| --- | --- |\n| 1 | Fushimi Inari |\n| 2 | Arashiyama |\n" });
// A database of a few posts with a status and a rating, and a page that shows it inside its text.
const values = Object.fromEntries(["item-1", "item-2", "item-3", "item-4"].map((item, i) => [`bookmark:web-acct:${item}`, { stage: ["To read", "Reading", "Done", "Done"][i], rating: i + 2 }]));
const tracker = await page({ kind: "database", title: "Reading tracker", icon: "🗂️", database: {
  sources: [], items: ["web-acct:item-1", "web-acct:item-2", "web-acct:item-3", "web-acct:item-4"], values,
  properties: [{ id: "stage", name: "Status", type: "select", options: [{ value: "To read" }, { value: "Reading" }, { value: "Done" }] }, { id: "rating", name: "Rating", type: "number" }],
  views: [{ id: "table", name: "Table", layout: "table" }, { id: "board", name: "Board", layout: "board", group: "stage" }],
} });
// A page inside the database is one of its rows, with the database's properties above its text.
await page({ parentId: tracker.id, title: "Notes on the CRDT paper", icon: "📝", markdown: "Merge rules matter more than the data type.\n" });
await page({ title: "Weekly review", icon: "🗓️", markdown: `What I read this week.\n\n![[page:${tracker.id}]]\n\nNext week: finish the CRDT paper.\n` });
const sub = await page({ kind: "folder", parentId: folder.id, title: "Archive" });
await page({ parentId: sub.id, title: "Old notes", markdown: "Nothing much." });
console.log(`Seeded ${S} as ${email}.\nBOOKMARKIO_TOKEN=${auth.token}`);
