# Bookmarkio sync server

One server keeps a person's library in step across their devices, lets several people use one server, and lets
people edit the same page at the same time with live carets. It runs two ways, with the same API:

- **Standalone:** `bun sync-server/index.ts` on any machine (a home server, a VPS, a NAS).
- **Inside the desktop app:** Settings → Devices → *Host sync on this computer*. The app starts the same server on
  port 4786 for phones and other computers on the LAN or Tailscale, and syncs to it itself.

Clients: the desktop app, the hosted web app the server serves at `/`, and the iOS app.

## Running it

Run it from a checkout of the whole repository, after `bun install` at its root. Live pages read and write documents
with the same schema the editor uses (`src/collab`), so the server needs the root's packages, not only its own folder.

```sh
bun install
SYNC_DATABASE=/var/lib/bookmarkio/sync.sqlite HOST=0.0.0.0 PORT=4786 bun sync-server/index.ts
```

| Variable | Default | |
| --- | --- | --- |
| `SYNC_DATABASE` | `bookmarkio.sqlite` | SQLite file. Blobs go in `<file>.blobs/` |
| `SYNC_BLOBS` | | Blob folder, if elsewhere |
| `HOST`, `PORT` | `127.0.0.1`, `4786` | Use `0.0.0.0` (or the Tailscale IP) to reach it from other devices |
| `SYNC_REGISTRATION` | | `open`, `invite` or `closed`. When set, admins can't change it |
| `SYNC_ADMIN_EMAIL` | | Makes that account an admin. Needed once when a server from before roles has several accounts |
| `SYNC_NAME` | `Bookmarkio` | Server name shown to apps until an admin renames it |
| `SYNC_PUBLIC_ORIGIN` | | Public origin when TLS ends at a proxy |
| `SYNC_MAIL_WEBHOOK` | | Enables password reset mail |
| `SYNC_BILLING`, `SYNC_*_LIMIT_*` | | Hosted-service plans and limits; off for self-hosting |

**Transport.** Apps accept `https://` anywhere and `http://` only on addresses that are private by construction:
loopback, `10/8`, `172.16/12`, `192.168/16`, Tailscale's `100.64/10` and `*.ts.net`, `*.local`. Tailscale already
encrypts the connection end to end, so `http://my-mac.tailnet-name.ts.net:4786` is fine. For anything on the public
internet, put the server behind a TLS proxy (Caddy, or `tailscale serve`/`funnel`).

## People and accounts

- The **first account** made on a server is its **admin**. A server upgraded from before roles makes its account the
  admin if it has exactly one; with several, it picks nobody, and the operator names one with `SYNC_ADMIN_EMAIL`.
  After that, registration follows the server's setting:
  `open` (anyone who can reach the server), `invite` (needs a code an admin made; the default inside the desktop app),
  or `closed`.
- Each person has a display **name** and a **colour** (presence carets and avatars). Defaults: a name from the email,
  a colour from a fixed palette.
- Each sign-in is a named **device** with a last-seen time; people can sign devices out.
- Admins see everyone, make or revoke invite codes, change roles, remove people, rename the server and change
  registration.

## Authentication

Native apps (desktop, iOS) send `Authorization: Bearer <token>`. The hosted web app uses the `bookmarkio_session`
cookie and same-origin requests. Tokens last 90 days.

```http
GET  /v1/server            → { name, version, protocol, registration, firstRun, features[] }   (no auth)
POST /v1/register          { email, password, name?, invite?, device? } → { email, token, user }
POST /v1/login             { email, password, device? }                 → { email, token, user }
POST /v1/logout
```

`user` is a profile: `{ id, email, name, color, role }`. `id` is a string. `device` names the sign-in, for example
"Ada's iPhone". Passwords are 10 to 1024 characters. Errors are `{ error }` with a sensible status: 401 bad password,
403 registration closed or invite needed or invalid, 409 email taken, 429 too many attempts.

```http
GET    /v1/me                         → profile
PATCH  /v1/me          { name?, color? (#rrggbb) }
GET    /v1/devices                    → [{ id, name, createdAt, lastSeen, current }]
DELETE /v1/devices/:id                  signs that device out
GET    /v1/account                    → storage, plan, limits and user
POST   /v1/password    { password, newPassword }   signs every device out
DELETE /v1/account     { password }

GET    /v1/admin/settings             → { name, registration, registrationLocked }
PATCH  /v1/admin/settings  { name?, registration? }
GET    /v1/admin/users                → [profile + createdAt, lastSeen]
PATCH  /v1/admin/users/:id { role: "admin" | "member" }
DELETE /v1/admin/users/:id
GET    /v1/admin/invites              → [{ id, hint, createdAt, expires, uses, maxUses }]
POST   /v1/admin/invites  { maxUses? = 1, days? = 7 } → { id, code: "ABCD-EFGH", ... }   the code is shown once
DELETE /v1/admin/invites/:id
```

Every `/v1/...` route is also served under `/api/...` for the hosted web app (cookie auth).

## What syncs, and how

A library has two kinds of data, synced two ways.

### 1. The change log: everything except page text

Bookmarks, tags, page titles, the page tree, icons, positions. Each field of each item is a register with a hybrid
logical clock stamp (`<16-digit ms>-<device uuid>`); the higher stamp wins. A device pushes its changed fields and
pulls everything after its cursor:

```http
POST /v1/exchange  { cursor, changes: [{ entity, id, field, value, stamp }] }   (≤ 256 changes, ≤ 8 MiB)
→ { cursor, more, changes: [...] }
```

Entities: `bookmark`, `page`, `tag` (and legacy `view`, `collection`). `$alive: false` deletes. Attachments and
archives travel as content-addressed blobs: `PUT/GET/HEAD /v1/blobs/<sha256>`.

Pull until `more` is false. Poll every 15 seconds, or sooner after a local edit; the hosted web app listens on
`GET /api/events` (server-sent events) instead.

### 2. Page documents: the text, merged live

A page's body is a **Yjs document**. Its ProseMirror tree (the Tiptap editor's schema, `src/collab/schema.ts`) lives
in the XmlFragment named `"default"`. Concurrent edits from any number of devices and people merge character by
character, offline edits merge on reconnect, and nobody's typing is lost.

A page is addressed as `<pageId>` in your own library, `<ownerUserId>/<pageId>` in someone else's (pages shared
with you), or `link/<token>/<pageId>` by its link (`link/<token>` is the page the link was made for), with or without
an account.

**Live (a page that is open):** a WebSocket speaking the standard
[y-websocket](https://github.com/yjs/y-websocket) protocol, one socket per page:

```
wss://server/v1/collab/<pageId>              Authorization: Bearer <token>
wss://server/v1/collab/<ownerId>/<pageId>
wss://server/v1/collab/link/<token>/<pageId>   no Authorization needed
```

Messages are binary: `[0 = sync][0 step1 | 1 step2 | 2 update][payload]`, `[1 = awareness][update]`,
`[3 = query awareness]`. The server sends sync step 1 and the current awareness when you join. Any y-websocket client
works (`y-websocket`'s `WebsocketProvider`, or y-crdt/yrs on iOS with the same framing). Messages over 16 MiB close the
socket. Viewers' updates are dropped. Close codes (`src/collab/close.ts`): 4401 signed out, 4403 access changed
(reconnect for the new role), 4404 the page was deleted (don't reconnect), 4409 start over from the server's
document, 4410 the account was deleted.

**Presence** is the awareness state, one per editor:

```ts
{
  user: { id, name, color },              // stamped by the server from the signed-in account ("Guest" without one); what a client sends is replaced
  cursor: { anchor, head },               // Yjs relative positions (y-prosemirror / Tiptap CollaborationCaret format)
  typing?: number                         // ms timestamp of the last keystroke; "typing" while under ~2 s old
}
```

**Background (a page that is not open):** a request/response exchange of the same updates, base64 encoded:

```http
POST /v1/docs/<page>/sync  { update?, stateVector?, seed?, peek? }
→ { conflict: false, update, stateVector }
→ { conflict: true,  update, stateVector }   (see seeds)
→ { missing: true }                           (peek only: the server has no document for the page yet)
GET  /v1/docs/<page>/markdown → { markdown }
```

Send what you have (`update`, typically `Y.encodeStateAsUpdate(doc, serverStateVector)` or the whole state) and your
`stateVector`; apply the `update` you get back. The change log tells you which pages changed: any incoming change to a
page's `markdown:*` field means its document moved on the server. `{ peek: true }` asks for the server's document
without creating one: the desktop app opens a page that way first, and only makes a document of its own when the
server has none or can't be reached within 3 seconds. One request per page at a time; a client that runs them in
parallel can make two first states.

**Seeds.** The desktop app keeps every page locally and may turn a page into a document while offline. Every device
and the server make a page's first state the same way (`seedUpdate(pageId, markdown)` in `src/collab/markdown.ts`,
with a fixed client id from `seedId(pageId, markdown)`), so first states made apart from the same text merge without
doubling. A device that made its own first state sends `seed` (that client id) with its whole state on its first sync:

- The server has no document for the page, and either no text for it or exactly the text the device's first state
  was made from: it takes the device's document as the page's. When the change log's text has moved on since (another
  app edited it), the server makes its document from that text and answers as below, so those edits aren't lost.
- The server's document contains that first state: an ordinary exchange.
- Otherwise it answers `conflict: true` with its document. The device starts from the server's copy and merges its own
  text into it with a three-way text merge (`mergeText(base, ours, theirs)`), where `base` is the text the device last
  exchanged with the server. Neither side's edits are lost or doubled; open editors reload (close code 4409).

`seed: 0` means "a document whose history this server has never seen" (a device that signed in to another server or
account). Clients that never work offline (web, iOS) never seed: they peek, then start from the server's document,
and keep it.

**Markdown stays available.** Search, excerpts, links, public shares, MCP tools and apps from before page documents
read markdown. The server writes each document's markdown into the change log (`page.markdown:<relay>`, a Yjs text
field) within about a second of an edit. A markdown edit from an older app or the REST API is merged with the live
document by a three-way text merge against the last text both agreed on, then applied as a structural diff, so
neither side's edits are lost and carets elsewhere on the page stay put. The desktop app keeps its own pages table in
step with each document the same way.

**Known limits.** Bookmark references inside a page (`bookmark:[…]` links) hold the device's own bookmark id in a
document, where the change log translates them per device; a reference made on one desktop opens on another only once
both have synced that bookmark under the same id. Text merges work line by line, then character by character inside a
changed line; when one side deletes a line the other edited, what the editing side typed is kept.

## Sharing pages with people on the server

`<owner>` is `me` for a page of your own library, or the owner's id for a page someone shared with you. Every route
under a page answers the whole panel again, so a client shows what it gets back.

```http
GET   /v1/page-access/<owner>/<page>                 → the Share panel as you see it: people, general access, link, grantable roles
POST  /v1/page-access/<owner>/<page>/invite          { emails: [..], role }                 add people (never lowers a role)
PATCH /v1/page-access/<owner>/<page>/members         { email, role | "remove" | "inherit" } full access only
PATCH /v1/page-access/<owner>/<page>/general         { audience: invited | link, role: edit | view, expires: 1d | 7d | 30d | never } or { inherit: true }
POST  /v1/page-access/<owner>/<page>/reset-link      a new link address; the old one stops at once
PATCH /v1/page-access/<owner>/<page>/settings        { editorsCanShare: true | false | null }
POST  /v1/page-access/<owner>/<page>/restore         { page } a subpage follows this page again
POST  /v1/page-access/<owner>/<page>/leave           take yourself off a page shared with you   → 204
GET   /v1/shared-pages                               → the top page of each tree shared with you: [{ ownerId, ownerEmail, ownerName, role, page, url }]
```

The apps reach the same routes as `/api/device-sync/page-access/...` and `/api/device-sync/shared-pages`.

Roles, weakest first: `view`, `comment` (reads like view until pages have comments), `edit`, `full` (also manages
sharing). They are defined once, in `src/contracts.ts` (`SHARE_ROLES`, `ROLE_LABEL`, `canEdit`). People are invited by
email, so an invite can wait for an account; an invite reaches every page under it until a subpage sets that person's
role itself. Private pages, and pages under them, are never shared.

`sync-server/permissions.ts` decides every question of who may open what: the Share panel, a page opened by its link
(`/p/<token>`) or by invite (`/page/<owner>/<page>`), a published page (`/s/<slug>`) and every live-document route
(`permissions.roleOf(user, owner, page)`). `sync-server/share-routes.ts` serves those routes and pages, and
`sync-server/publications.ts` keeps what is published. A sharing change closes any live connection whose access changed
(close code 4403), so it reconnects with what it has now.

### Opening a page by its link

A link opens its page and the pages under it, as far as each allows. Its token, in the address, is all these routes need;
a sign-in sent along keeps its own name, colour and role where that is higher. No other route takes a token.

```http
GET  /v1/links/<token>[/<page>]               → { owner: { name, color }, page: { id, title, icon?, kind? }, role, children: [{ id, title, icon?, kind? }], url }
GET  /v1/collab/link/<token>[/<page>]           the live document (WebSocket)
POST /v1/docs/link/<token>/<page>/sync          the background exchange
GET  /v1/docs/link/<token>/<page>/markdown    → { markdown }
```

`kind` is `folder` or `database`, which have no document of their own; `url` is the page's address in a browser, and
`children` the pages inside it that the link opens. A link that is wrong, reset or switched off answers 404, an expired
one 410, and a role that can only read is refused edits with 403. Whatever a link had open closes with 4403 within a
second of it stopping; asking again answers as above. Requests without an account are limited to 600 a minute from one
address (429). An app without an account uses `/v1` and sends no `Origin`; the web app's `/api` copies take writes and
sockets only from its own pages.

In a browser, `/p/<token>[/<page>]` is a light page to read, or the web app's editor on that page alone when the reader
may edit it. Folders and databases keep the light page. Bookmarks and pages mentioned inside a shared page belong to
the owner's library, so the editor shows them as unavailable.

## Databases (pull request 5)

A database is a page whose `database` field holds its schema, views and hand-added rows as one JSON value. In the
change log that field is last-writer-wins, so two devices editing it offline lose one side. The fit with this server:
move the `database` value into the page's Yjs document as a `Y.Map("database")` (properties, views and rows each a
nested `Y.Map` keyed by id), so two people adding rows or editing different cells merge, and a large database syncs as
small updates instead of a multi-megabyte field. Until then databases keep working through the change log unchanged.

## Embedded in the desktop app

The desktop app's own server (`src/main.ts`, loopback only) can start the sync server in the same process
(`createSyncServer` from `sync-server/server.ts`) on `0.0.0.0:4786`, with its database in the app's data folder. The
app then signs in to it like any other server, so the Mac's library syncs to phones through it, and it keeps working
the same when it later points at a standalone server instead. Settings → Devices shows the addresses to use from
other devices: the LAN address and, when Tailscale is running, the Tailscale address and MagicDNS name.
