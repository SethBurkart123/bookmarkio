# Bookmarkio for iPhone and iPad

A native SwiftUI app that signs in to a Bookmarkio sync server: the one the desktop app hosts (Settings → Devices →
Host sync on this computer) or the standalone `bun sync-server/index.ts`. Both speak the same API
([docs/sync-server.md](../docs/sync-server.md)), so the app connects to either the same way.

## How it's built

Two layers, so it feels like iOS and still looks and edits like Bookmarkio.

- **Native for everything iOS has a component for.** Tabs (with the iOS 18 sidebar on iPad), navigation stacks with
  large titles, lists with swipe actions and long-press menus, sheets, forms, search, pull to refresh, the share
  sheet, Safari's in-app browser, haptics and Dynamic Type. Text is set in Inter, Bookmarkio's typeface, at iOS's
  text-style sizes; the tint is Bookmarkio's brand blue.
- **The desktop's own React views where the content is Bookmarkio's.** A page opens in the desktop editor (slash menu,
  tables, to-dos, bookmark mentions, uploads, autosave) and a post renders through the same plugin views as desktop
  (videos, threads, archived articles, transcripts, the note). They run in a `WKWebView` built from `ui/` by
  [`web/build.ts`](web/build.ts), so every improvement to the desktop editor reaches the phone with no extra work.

The web views load from `bookmarkio://app/`. The app's URL scheme handler
([`AppSchemeHandler`](Bookmarkio/Web/AppSchemeHandler.swift)) serves the bundled files and forwards `/api`, `/media`
and `/v1` to your server with the session attached. The desktop UI's relative requests work unchanged, nothing crosses
origins, and the session token stays in the keychain, never in JavaScript. Live page editing (y-websocket on
`/v1/collab/<page>`) goes through [`WebSocketRelay`](Bookmarkio/Web/WebSocketRelay.swift): the page's WebSocket is a
stand-in that the app backs with a real `URLSessionWebSocketTask` carrying the session.

Where each concern lives:

- **Server calls:** [`ServerAPI.swift`](Shared/ServerAPI.swift) has one typed method per server address, with the
  response types and the single `ShareRole` type. Screens call those methods and never build a path; the web views
  reach the server through `AppSchemeHandler` instead.
- **Desktop views:** the web side imports from [`ui/embed.ts`](../ui/embed.ts), the one list of what it takes from
  `ui/`. `tsconfig.json` type-checks `ios/web` with the rest of the repository.
- **Which page:** a page shared with you is addressed `<owner id>/<page id>`; `PageAddress` reads and writes that form.

Android later: the server API, the web views and this split carry over; only the native shell would be new.

## Building

Needs Xcode 26 (the app icon is an Icon Composer file), iOS 18 or later, and [Bun](https://bun.sh).

```sh
bun install          # once, at the repository root: the web views build from ui/
open ios/Bookmarkio.xcodeproj
```

Pick your team under Signing for all three targets (Bookmarkio, ShareExtension and Widget), then run. The "Build web views" phase
runs `bun ios/web/build.ts` into the app bundle on every build.

From the command line, for the simulator:

```sh
xcodebuild -project ios/Bookmarkio.xcodeproj -scheme Bookmarkio -destination 'platform=iOS Simulator,name=iPhone 17' build
```

The app, the share extension and the widget share the session through the keychain group `$(AppIdentifierPrefix)app.bookmarkio.shared`.

### A demo library

`bun ios/scripts/seed-demo.ts` fills a throwaway server with sample posts, long and odd titles, tags and pages, and
prints a session token. It signs in as demo@example.com unless `BOOKMARKIO_EMAIL` and `BOOKMARKIO_PASSWORD` say otherwise.

### Working on the web views without a phone

```sh
bun ios/web/build.ts
BOOKMARKIO_SERVER=http://127.0.0.1:4786 BOOKMARKIO_TOKEN=<token from POST /v1/login> bun ios/web/preview.ts
# open http://127.0.0.1:4790/#/page/<page id>  or  /#/post/<bookmark id>, in a phone-sized window
```

## Connecting

Type the server's address: the computer's name (`my-mac`), its Tailscale address (`100.101.102.103` or
`my-mac.tailnet-name.ts.net`) or a full `https://` address. Without a port, 4786 is tried. Plain `http://` is only used
for private addresses (home networks and Tailscale, which encrypts the connection itself); anything on the public
internet needs HTTPS. A new server's first account becomes its admin; after that, the server's registration setting
decides who may join (open, invite code, or closed).

## Feature checklist against the desktop app

✅ done; what stays on the desktop has no mark and says why

**Connecting and accounts**

- ✅ Connect to the desktop app's server or a standalone one, by name, LAN or Tailscale address
- ✅ Sign in, create an account, invite codes, first account becomes admin
- ✅ Signed out from elsewhere returns to sign-in
- ✅ Profile name and colour (your caret colour), devices list with sign-out
- ✅ Server admin: server name, who may join, invite codes, people and roles
- ✅ Servers on the local network listed by themselves (Bonjour), and a QR code from desktop Settings → Devices
- ✅ Change password, delete account, password reset by mail

**Library**

- ✅ Everything, Inbox, Archive; filter by platform and tag; sort by saved, posted, title, author
- ✅ Infinite scroll, pull to refresh
- ✅ Swipe to archive, delete or tag; long-press menu (open, share, copy link, archive, tags, delete)
- ✅ Open a post as desktop draws it: videos and players, threads, archived article reader, transcript, note, backlinks
- ✅ Add a link by hand with tags and a note
- ✅ Tag editor
- ✅ Collections (platform folders) and authors as filters, sorting either way
- ✅ List and grid. The desktop's table stays there: a phone has no room for columns
- ✅ Select many to archive, tag or delete
- ✅ Tag colours and icons, renaming and deleting tags, suggested tags
- ✅ Clip a transcript to a page. Choosing a video's resolution stays on the desktop, which downloads them
- ✅ Live library refresh: the library is kept on the device and follows the server's event stream while the app is open

**Search**

- ✅ Search posts and pages together, as the server ranks them
- ✅ Browse by tag and platform from the search tab
- ✅ Video moments: the matching line of a transcript under a result opens the post there

**Pages**

- ✅ Pages and folders tree, new page, new folder, rename, move, delete
- ✅ The desktop editor: blocks, slash menu, tables, to-dos, mentions of posts and pages, uploads, autosave
- ✅ Formatting bar above the keyboard (bold, italic, heading, lists, to-do, quote, code, insert block)
- ✅ Links to pages and posts inside a page open natively; web links open in Safari's sheet
- ✅ Publish a page to the web with a link, custom address, take it down (works on today's server)
- 🔶 Share a page with people on the server (full access, edit, comment, view), anyone-with-the-link access with reset, and Shared with You, through `/v1/page-access` and `/v1/shared-pages` (pull request 7). A page shared with you offers Share but not Delete or Publish
- ⬜ Link expiry, "Editors can share" and per-subpage overrides from the desktop's Share panel
- 🔶 Live editing with others' carets in their colours: the app relays the page's socket; the caret UI arrives with
  the desktop editor's collaboration support, which the web views pick up as they are
- ✅ Graph view: pinch, pan, tap to open
- 🔶 Opening a page someone shared with you in the editor: the desktop editor opens `<owner>/<page>` and the app relays its socket path as it is (pull request 9)

**Databases (pull request 5) and table blocks (pull request 6)**

- ✅ Both render and edit through the desktop editor: a database page, one embedded in a page, its rows opening as
  pages with their properties, and table blocks
- ✅ Touch: board columns page sideways and a card moves from its menu; gallery and timeline fit a phone
- ✅ A row opens as a native form of its properties

**Capture**

- ✅ Share sheet: "Save to Bookmarkio" from Safari or any app, with tags and a note
- ✅ Pictures, videos and files, from the share sheet or picked in the app
- Signing in to platforms and syncing them runs on the desktop; Settings lists the connected ones

**Settings**

- ✅ Account, server and its status, library counts, open on the web, sign out
- ✅ Storage used on the server and on this device, the search engines and the connected platforms, read-only
- AI connections, keyboard and updates are the desktop's own machine settings

**iOS extras**

- ✅ iPad: a sidebar with Inbox, Archive, tags, platforms and their collections; list and post side by side; menu-bar
  shortcuts; drag a page onto a folder or a post onto a page; a post or page in its own window
- ✅ Recent Saves widget, Add Link control, Spotlight search of saved posts, Shortcuts (Save Link, Search Library, Open
  Page, Open Post, Add Link)
- ✅ Offline: every post, its screen and its files download on Wi-Fi and read without the server, as do pages opened on
  this device; edits to either are kept and sent when the server is back
- ✅ Text sizes up to the largest, Bold Text, VoiceOver labels, light and dark
