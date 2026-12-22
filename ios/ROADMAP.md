# Bookmarkio for iPhone and iPad: finishing the app

This is the work left to bring the iOS app (this folder, pull request 8, branch `ios-app`) to parity with the desktop
app, on iPhone and iPad, together with every server or desktop piece a feature needs. It is written for an agent
working on a Mac with Xcode. Read [README.md](README.md) first for how the app is built.

## How to work

- **Branch:** work on `ios-app`. Never merge it into `main` and never push to `main`; the owner merges.
- **One batch at a time,** in the order below. A batch is done when it builds, its checks pass and it is pushed.
- **Build:** `bun install` at the root, then build the `Bookmarkio` scheme in Xcode (or
  `xcodebuild -project ios/Bookmarkio.xcodeproj -scheme Bookmarkio -destination 'platform=iOS Simulator,name=iPhone 17'`).
  The "Build web views" phase runs `ios/web/build.ts`, so web errors surface in the Xcode build too.
- **Check the rest of the repository** after any change outside `ios/`: `bunx tsc --noEmit -p .` (this covers
  `ios/web`), `bun test`, and the test file for the server area you changed.
- **Run against a real server.** Start one with `mkdir -p /tmp/bk && SYNC_DATABASE=/tmp/bk/db.sqlite PORT=4786 HOST=0.0.0.0 bun sync-server/index.ts`
  and fill it with `bun ios/scripts/seed-demo.ts` (see the README's "Demo library"). Sign in from the simulator at
  `http://localhost:4786`. For sharing and live editing, register a second account and use a second simulator.
- **Screenshots:** after each batch, take light and dark screenshots of every screen the batch touched, on an iPhone
  simulator (iPhone 17) and an iPad simulator (iPad Pro 13-inch, landscape). Commit them to the `ios-app-screenshots`
  branch under `ios/screenshots/<batch>/`, not to `ios-app`, and link them in the pull request.
- **Keep the structure:** every server address goes through a typed method in [Shared/ServerAPI.swift](Shared/ServerAPI.swift);
  screens never build paths. The web side imports from [ui/embed.ts](../ui/embed.ts) only (bridge.ts excepted, see its
  comment). One role type (`ShareRole`), one page address type (`PageAddress`).
- **Native first:** use the iOS component wherever iOS has one (lists, menus, sheets, forms, `.searchable`, swipe
  actions, `ContentUnavailableView`, `ShareLink`, context menus, `.keyboardShortcut`, `.hoverEffect`). Use Inter through
  `.bookmarkioFont(...)` and the brand tint from `Theme`. Content that is Bookmarkio's own (a page, a post) stays in the
  desktop's React views through `WebSurface`.
- **New dependencies:** ask the owner before adding any npm package or Swift package.
- **After each batch:** update the checklist in [README.md](README.md) (✅ done, 🔶 waiting on a server change in
  flight, ⬜ to come), update this file's batch with what landed, commit with a message that says what changed, push,
  and tell the owner what to look at.

## Batch 0: get to a clean build on the latest code

1. Merge `main` into `ios-app` (it now has databases and table blocks). When pull request 9 (sync server) and pull
   request 7 (page sharing) are merged into `main`, merge `main` again.
2. These commits have not been compiled yet. Build and fix whatever the compiler finds, keeping each fix small:
   `67c613e`, `347bbd2`, `f7c5bae`, `976074d`, `fbc7a35`, `f4b1e31`. The largest is `976074d` (new
   `Shared/ServerAPI.swift`, a rewritten `Pages/PageShareSheet.swift`, and every screen moved onto the typed calls).
   Body-taking calls in `ServerAPI.swift` are `nonisolated(nonsending)` like `send` and `perform`; keep it that way.
3. Check end to end: sign in, open Library, open a post (a YouTube one with a transcript), open a page and type,
   change Dynamic Type to a large size and see posts and pages scale, background the app, save a link from Safari's
   share sheet, return and see it in Library.
4. Pages: a page with a database and a page with a table block both render and edit in the page editor.

**Landed.** `main` is merged (pull requests 5, 6 and 9) and builds with no errors or warnings in Swift 5 and Swift 6
mode; the commits above needed no fixes. Pull request 7 is still open: merge `main` again once it lands. The checks
found and fixed:

- A database's page row did nothing: the desktop "peeks" it in a side panel. The bridge now opens it as a pushed page.
- A database number field's −/+ never saved: they change the value without focusing the field, so no blur came.
- Transcript times shifted their text once a cue passed 10:00; the rows now share one column grid.
- After about four pages every request waited 30 s and the app said it couldn't reach the server: each page's event
  stream held one of iOS's four connections per host and was never stopped. Each web view now has its own session,
  closed with its page.
- The seed adds a transcript to the YouTube post, a "Reading tracker" database with a row page, and "Weekly review",
  which embeds it.

Left for later: post text doesn't follow Dynamic Type yet (Batch 8); a Wikipedia link saved from Safari is titled
with its host because the server's fetch gets no title from Wikipedia (other sites do); a page takes a few seconds to
appear in the simulator; the "Board" tab label is cut off on a phone. `bun test` has one failure that `main` has too
(`test/links.test.ts`, "web needs no account"), which passes on its own.
Screenshots: `ios/screenshots/0/` on the `ios-app-screenshots` branch.

## Batch 1: iPad

What iPad users expect, beyond the sidebar `TabView(.sidebarAdaptable)` already gives.

- **Welcome screen:** it says "now on your iPhone" on iPad too, and its button spans the whole width.
- **Split view:** on regular width, Library, Search and Pages become a `NavigationSplitView`: the list in the content
  column and the opened post or page in the detail column, with the selection kept when you switch. Keep today's
  `NavigationStack` on compact width. Files: `Library/LibraryView.swift`, `Search/SearchView.swift`,
  `Pages/PagesView.swift`, `App/BookmarkioApp.swift`. Routes (`Route` in `LibraryView.swift`) still push inside the
  detail column.
- **Library filters in the sidebar:** on iPad the sidebar lists Inbox, Archive, each platform (with its collections as
  children) and tags, the way the desktop's sidebar does (`ui/filters.tsx`). Use `TabSection` for the platform and tag
  groups, fed by `AppModel.facets`.
- **Keyboard shortcuts** (`.keyboardShortcut` and a `.commands` / `UIKeyCommand` menu so ⌘ shows the list): ⌘N new
  page, ⇧⌘N new folder, ⌘L add link, ⌘F search, ⌘R refresh, ⌘E archive the selected post, ⌘⌫ delete it, ⌘T tags,
  ⌘1/⌘2/⌘3 switch tabs, ↑/↓ move the selection in a list, Return opens it, Esc closes a sheet. Match the desktop's keys
  where it has them (`ui/shortcuts.ts`, `ui/keyboard.tsx`).
- **Pointer:** `.hoverEffect` on rows and toolbar buttons, right-click menus (context menus already work), drag a post
  onto a page row to mention it, drag a page onto a folder to move it.
- **Several windows:** support multiple scenes (`UIApplicationSupportsMultipleScenes`), and open a post or page in a new
  window from its context menu (`openWindow` with a `WindowGroup(for: Route.self)`).
- **Checks:** iPad landscape and portrait, Stage Manager with two windows, a hardware keyboard (⌘ shows the shortcut
  list), and iPhone unchanged.

**Landed.** All of the above: `ListDetail`, `RouteList` and `Opened` in `Library/LibraryView.swift`, the sidebar tabs,
menu bar and windows in `App/BookmarkioApp.swift`, and `DropOnPage` in `Pages/PagesView.swift`. Rows and toolbar
buttons keep iOS's own pointer hover, and ↑/↓ come with `List(selection:)`. Also:

- Posts and pages open in about 0.8 s instead of 3.2 s. WebKit spent about 2.5 s starting a process for each new web
  view; `WebSurface` now keeps a spare one started.
- The extra sidebar tabs exist only on regular width: an iPhone's tab bar ignores `.defaultVisibility(.hidden, for:
  .tabBar)`, and an iPad's only honours it with `.tabViewCustomization`.
- The menu bar sees the open post through a focused value that compares by id and archived state. With closures it
  never compared equal, and the post screen redrew in a loop.
- Text that said "iPhone" names the device's model, and the sign-out dialog points at its button.
- Not checked, because the simulator driver can't do them: ⌘ shortcuts and the menu bar, ↑/↓, Esc, drag and drop, and
  Stage Manager with two windows side by side. Mentioning a post was checked against the server: it appends
  `[[bookmark:<id>]]` and a stale revision is refused. The demo library has no collections, so the Platforms section
  showed none.
- Screenshots: `ios/screenshots/1/` on `ios-app-screenshots`.

## Batch 2: library power features

- **Select many:** an Edit button and two-finger swipe to select in every bookmark list, with a bottom bar for
  Archive, Move to Inbox, Tags and Delete. The server takes it in one call: `POST /api/bookmarks/bulk` with
  `{ ids, archived?, addTags?, removeTags?, delete? }` (`BulkEdit` in `src/contracts.ts`). Add
  `bulkEdit(ids:archived:addTags:removeTags:delete:)` to `ServerAPI.swift`. Check the sync server's handler in
  `sync-server/hosted-library.ts` (`id === "bulk"`) accepts `delete`; add it there with a test if not.
- **Collections and authors as filters:** collections come in `Facets.plugins[].collections`; authors from
  `GET /api/creators?q=`. Add both to the filter menu (iPhone) and sidebar (iPad), and to `LibraryQuery.items` as
  `collection=` and `author=` / `authorHas=`. Desktop reference: `ui/filters.tsx`, `ui/notes/creators.tsx`.
- **Sort:** saved, posted, title, author, each ascending or descending (`sort` and `dir`), in the filter menu.
- **Tags:** a Tags screen (from the filter menu and the iPad sidebar) to rename (`PATCH /api/tags/:id` `{ name }`),
  delete (`DELETE /api/tags/:name`) and set a colour and icon (`PUT /api/tags/:name` `{ color, icon }`, `TagColor` in
  `src/contracts.ts`). Show tag colours on `TagChip` in `Library/BookmarkRow.swift`. Desktop: `ui/tags.tsx`,
  `ui/tag-row.tsx`.
- **Suggested tags:** `GET /api/auto-tags` lists `{ id, title, tag, score }`; accept some with `POST /api/auto-tags`
  `{ suggestions: [{ id, tag }] }`. A "Suggested Tags" screen with swipe to accept or skip, like `ui/autotag.tsx`.
- **Grid view:** a toggle between the list and a grid of cards (`LazyVGrid`, thumbnail first), remembered per device.
  Desktop: `ui/grid.tsx`.
- **Live refresh:** while a list is on screen, listen to `GET /api/events` (Server-Sent Events of `AppEvent`, see
  `src/contracts.ts` and the sync server's `sync-server/events.ts`) natively with `URLSession.bytes`, and bump
  `AppModel.libraryVersion` or `pagesVersion` when an event says bookmarks or pages changed. Reconnect with backoff, and
  stop when the app goes to the background. The web views already get events through `AppSchemeHandler`.
- **Checks:** select 3 posts and archive them in one go; rename a tag and see every row change; accept a suggested tag;
  save a post on the desktop and watch it appear on the phone without pulling.

**Landed.** Select works in every list and grid, Select All loads the rest of a search first, and edits queue on the
device (`Library/Library.swift`) and go out in batches of 10,000, the server's limit. Collections, authors and sort
direction are in the filter menu (`Library/LibraryFilterMenu.swift`, `AuthorPicker.swift`) and the iPad sidebar; Tags
and Suggested Tags are screens of their own. The library is kept on the device whole and follows the event stream, so
there is no `libraryVersion`.

- Renaming a tag to another tag's name is refused by both servers (409); the form says the name is taken. It doesn't merge.
- Desktop's rocket has no SF Symbol: it shows as a paper plane.
- Not checked: the two-finger swipe to select, which the simulator driver can't do.

## Batch 3: search and video

- **Moments in results:** `GET /api/bookmarks?q=` returns `moments` (`Moment` in `src/contracts.ts`) for posts whose
  transcript matched. Show the best moment under the row ("at 12:34: …the matching words…"); tapping it opens the post
  at that time (`Route.bookmarkID(id, seconds:)` already carries it into the transcript).
- **Clips:** in a post with a transcript, select transcript text and "Clip to Page" (native menu from the web view's
  selection via the bridge, or the desktop's own clip menu inside the web view). Server:
  `POST /api/bookmarks/:id/clips` `{ text, seconds, destination: { kind: "page", id } | { kind: "new", title } }`.
  Then open the page.
- **Video resolution:** a quality menu on saved videos. `GET /api/bookmarks/:id/media/qualities?index=` and
  `POST /api/bookmarks/:id/media` `{ index, height }`. On the sync server, `media` answers 409 until the desktop has
  synced the download; show that message plainly.
- **Checks:** search a spoken phrase and land on the right second; clip a transcript line into a new page; switch a
  video from 720p to 1080p.

**Landed.** A search result shows its best moment, which opens the transcript at that line, marked (on desktop too).
Selecting transcript text offers Clip to Page in iOS's own edit menu (`Library/ClipSheet.swift`).

- No quality menu on iOS: a sync server keeps one file per video and always answers that there are no other qualities.
  The desktop picks the resolution; an unsaved video's Download shows the server's own words for that.
- The grid doesn't show moments; the list does.

## Batch 4: accounts and connecting

- **Change password:** Settings → Account → Change Password, `POST /v1/password` `{ password, newPassword }`.
- **Delete account:** Settings → Account → Delete Account, confirm with the password, `DELETE /v1/account`
  `{ password }`, then sign out. Wording must say the library and pages are deleted from the server.
- **Password reset:** "Forgot password?" on the sign-in step, `POST /v1/password-reset/request` `{ email }` (only when
  `/api/runtime` says `passwordResetEnabled`). The mail links to the server's web page; also accept a
  `bookmarkio://reset?server=…&token=…` link that opens a native form calling `/v1/password-reset/confirm`. Check what
  the server's mail sends (`sync-server/server.ts`, reset routes) and make both work.
- **Find servers on the network (server and desktop change):** the sync server (`sync-server/index.ts`) and the
  desktop's built-in server (`desktop/`, hosting) advertise `_bookmarkio._tcp` over Bonjour with a TXT record of name
  and protocol. This needs an mDNS library (for example `bonjour-service`): ask the owner before adding it. iOS browses
  with `NWBrowser` on the Server step of `Connect/ConnectFlow.swift`; add `NSBonjourServices` (`_bookmarkio._tcp`) to
  `Bookmarkio/Info.plist`. Tailscale does not carry Bonjour, so typing an address stays.
- **QR code from the desktop (desktop change):** Settings → Devices on the desktop (`ui/devices.tsx`, `ui/syncing.tsx`)
  shows a QR code of `bookmarkio://connect?server=<address>` (plus an invite code when the server needs one). iOS scans
  it with `DataScannerViewController` (VisionKit) from the Server step, and opens the same link from the Camera app
  (register the `bookmarkio` URL scheme for the app, not only the web views' scheme handler).
- **Checks:** on the same Wi-Fi the server appears in a list and connects in one tap; scanning the desktop's code fills
  the address; change the password and sign in again; delete a throwaway account.

**Landed.** `Settings/AccountView.swift`, `Connect/PasswordReset.swift`, `Discovery.swift` and `QRScanner.swift`; every
`bookmarkio://` link is one `AppLink` (`Shared/AppLink.swift`), handled in `App/OpensLinks.swift`. The reset mail's
webhook also gets an `appUrl`. The servers advertise themselves over Bonjour and the desktop shows the QR code.

- A session the server ends keeps edits not sent yet, and sends them after signing in again. Signing out drops them, and says so first.
- Not checked: scanning with a real camera, and the local network prompt on a real device.

## Batch 5: page sharing, graph and databases

Needs pull request 7 merged (it adds `/v1/page-access` and `/v1/shared-pages`).

- **Rest of the Share panel** in `Pages/PageShareSheet.swift`, matching `ui/sharing/share-panel.tsx` and
  `ui/sharing/people.tsx`:
  - Link expiry: `PATCH /v1/page-access/<owner>/<page>/general` `{ expires: "never" | "1d" | "7d" | "30d" }`
    (`setGeneral` and `EXPIRY` in `sync-server/permissions.ts`), shown as a menu (Never, 1 day, 7 days, 30 days).
  - Leave a page shared with you: `POST …/leave` (route in `sync-server/share-routes.ts`).
  - "Editors can share": `PATCH …/settings` `{ editorsCanShare: true | false | null }` (null follows the page above).
  - Pages below with their own settings: list `panel.overrides`, each opening its own Share panel; "Same as the page
    above" (`role: "inherit"` on `…/members`, `{ inherit: true }` on `…/general`) and restore (`POST …/restore`).
  - Add the matching typed methods to `ServerAPI.swift` and the fields to `PageAccessPanel`.
- **Live carets:** with two simulators on one shared page, both carets show in the account colours, and typing
  appears on the other side. If carets don't show, the gap is in the web side (`ui/notes/live.ts`,
  `ios/web/bridge.ts` socket relay, `Web/WebSocketRelay.swift`); fix it there and test end to end.
- **Editing by link:** open a page's "Anyone with the link can edit" link on a phone signed in to another account, and
  on a phone that isn't signed in. Make both work: the app should open such a link (universal link or the
  `bookmarkio://` scheme) into the editor, and the server must accept the link token on the document and socket routes
  (pull request 7 adds "link token on document routes", and its latest commit hides Can edit for links "until the
  editor opens pages by link": finish that on the desktop editor side too, then show Can edit for links on iOS).
  Routes: `sync-server/share-routes.ts`; check `/v1/collab` accepts the link token as well.
- **Graph view:** a Graph screen from Pages (toolbar button) that shows `ui/notes/graph.tsx` in a `WebSurface` route
  `graph` (add a `GraphSurface` in `ios/web/surfaces/` and export what it needs through `ui/embed.ts`). Tapping a node
  opens the page or post natively through the bridge's `open-page` and `open-post` messages.
- **Databases natively where iOS does better:** a database's row opens as a native `Form` sheet (one field per
  property, by type: text, number, select, multi, date, checkbox, url) that writes through the same page API the
  desktop's database uses (`ui/notes/database/store.ts`, `rows.ts`; server side in `sync-server/hosted-pages.ts`).
  Board view as horizontally paged columns. Table, timeline and chart views stay in the web view. Live updates between
  two devices must work on the merged sync server; if databases don't sync live there, fix the server side and add a
  test.
- **Checks:** share a page by link with expiry, open it on the second simulator, edit together; open the graph and jump
  to a page; edit a database row natively and see it change on the desktop.

**Landed.** The Share panel is complete (`Pages/PageShareSheet.swift`, `PagePublishPane.swift`). A page's link opens in
the app over whatever it shows (`Shared/PageLink.swift`, `Pages/LinkedPageView.swift`), as your account when it is on
your server and as a guest otherwise; the sync server's web app edits by link too, signed in or not. The graph is
`ios/web/surfaces/graph.tsx`, a database row's form is `Pages/DatabaseRowSheet.swift`, and databases update live.

- The server gives an editor by link only what the read-only page shows of its embedded bookmarks.
- In a page you can edit, a tap on a link places the caret, as on desktop.
- What a guest types offline is lost if they close the page before the connection is back.

## Batch 6: capture

- **Images and files from the share sheet (server change):** the share extension accepts `public.image`, `public.movie`,
  `com.adobe.pdf` and `public.file-url` as well as links (`ShareExtension/Info.plist` activation rule and
  `ShareViewController.swift`). It uploads them as multipart to `POST /api/files` (out: `Bookmark[]`). The desktop's
  server has this route (`src/server`); the sync server's hosted library does not (`sync-server/hosted-library.ts` has
  no `files` resource). Add it there, storing the blobs as the server already does for media (`sync-server/blobs.ts`),
  with a test in `test/` and a size limit. Then add `uploadFiles(...)` to `ServerAPI.swift`.
- **Add a file from inside the app:** the Add sheet gets "Choose File" and "Photo Library" (`PhotosPicker`,
  `.fileImporter`), using the same upload.
- **Platforms that sync:** signing in to platforms runs on the desktop. In Settings, list the connected platforms and
  accounts read-only (`GET /api/plugins`, `GET /api/accounts`) with their post counts and last sync, and say that
  connecting one happens on the desktop.
- **Checks:** share a photo and a PDF from Photos and Files; each becomes a post that opens on the phone and the
  desktop.

**Landed.** `POST /api/files` on the sync server (100 MB a file), and one upload path for both the share sheet and the
Add sheet (`Shared/Upload.swift`): several files at once, HEIC sent as JPEG, what failed stays listed to try again. An
uploaded file opens whole in Quick Look; a PDF shows its first page. Settings lists connected platforms read-only.

- Not checked: memory while sharing a very long video on a real device (it is streamed from disk).

## Batch 7: iOS extras

- **Widget:** a WidgetKit extension target (add it in Xcode; it reads the session through the same keychain access
  group `$(AppIdentifierPrefix)app.bookmarkio.shared`). Small and medium "Recent saves" widgets (title, platform,
  thumbnail) and a "Save link" control. Timeline refresh every 30 minutes and when the app saves.
- **Spotlight:** index saved posts with `CSSearchableIndex` (title, author, platform, tags) as they load, and open the
  post from a Spotlight result (`onContinueUserActivity(CSSearchableItemActionType)`).
- **Shortcuts:** App Intents for Save Link (URL, tags, note), Search Library (returns posts), Open Page, and Add to
  Inbox from the share sheet in Shortcuts. Add `AppShortcutsProvider` phrases.
- **Offline:** keep the last loaded library pages, opened posts and pages readable without the server (a small on-disk
  cache in the app container, and `WKWebsiteDataStore` already keeps the web views' drafts per account). Queue native
  writes (archive, tags, delete) made offline and send them when the server is back, newest edit winning as the server
  does. Page edits offline: the editor keeps drafts in localStorage already (`ui/notes/held.tsx`); check they reach the
  server after reconnecting and that conflicts show the Held view.
- **Checks:** add the widget and see a new save within a refresh; find a post in Spotlight; run "Save Link" from
  Shortcuts; turn on airplane mode, read a post and archive one, turn it off and see the archive reach the server.

**Landed.** The `Widget` target (`ios/Widget`: Recent Saves small and medium, and an Add Link control), Spotlight
(`Library/Spotlight.swift`), Shortcuts (`Intents/`), and the whole library offline: every post with its files, every
page opened here, and edits to both sent on reconnecting. All of it was run in the simulator except the control, whose
intent was run from Shortcuts.

- A widget's button can't take a link from the clipboard, so "Add Link" opens the app's sheet.

## Batch 8: settings parity and finish

- **Settings:** the desktop's Settings has Platforms, Search (engines and models), Storage, AI connections, Keyboard and
  Updates. On iOS: Storage shows usage (`GET /api/media/usage`) and the media policy (`GET /api/media/policy`) read-only;
  Search shows the server's engines (`GET /api/search`) read-only; the rest say they are set on the desktop. Don't
  rebuild the desktop's settings screens.
- **Accessibility:** VoiceOver labels on every row and button, Dynamic Type up to AX5 without clipping, Reduce Motion,
  and Bold Text. Posts don't scale yet: `ui/style.css` sets post text in px, and only rem text follows the app's
  `--ios-text-scale`. Run the Accessibility Inspector audit on each tab.
- **Final pass:** every README checklist item is ✅ or says why it stays on the desktop; the pull request body lists
  what was built and links the screenshots; the full test suite and type-check pass; a clean build from a fresh clone
  works with only `bun install` and a signing team.

**Landed.** Settings shows storage (with Remove Downloads), search and platforms read-only. Posts and pages scale with the
reader's text size through their viewport (`setTextScale` in `WebSurface.swift`), icons and spacing included; at
accessibility sizes a row's thumbnail becomes a banner below the text. Tag names are drawn darker than their colour so pale ones can be read.

- **Design pass:** every list and form sets its rows the same way (`Shared/Rows.swift`): icons in one column that grows
  with the text, notes at footnote size, and on an iPad a readable width. Badges, avatars, thumbnails and the sidebar's
  icons grow with the text. Nothing to tap is smaller than 44 points, in the web views too (`ios/web/index.css`).
- Not checked: a full VoiceOver walk and the Accessibility Inspector audit, which need a person. Labels, values and
  selected states were read from the accessibility tree instead.
