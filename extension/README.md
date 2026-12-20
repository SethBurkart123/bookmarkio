# Bookmarkio browser extension

One extension for Chrome, Edge, Brave, Opera, Vivaldi, Arc, Helium and Firefox. By default it is a saver: save the page you're on, a link you paste, a right-clicked link, or selected text as a highlight. Setup also offers passive capture: on sites whose Bookmarkio plugin has a `capture` export (X for now), what you bookmark, like and repost is backed up as you do it.

```sh
cd extension
bun install
bun run build            # .output/chrome-mv3, for every Chromium browser
bun run build:firefox    # .output/firefox-mv3, Firefox 136 or later
```

- **Chromium:** open the browser's extensions page, turn on Developer mode, click Load unpacked and pick `.output/chrome-mv3`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, click Load Temporary Add-on and pick `.output/firefox-mv3/manifest.json`.

Setup opens on install. It detects the browser and shows its steps for allowing user scripts: the per-extension "Allow user scripts" switch on Chromium 138 and later, and one permission prompt on Firefox. Older Chromium, which needed Developer mode instead, is the saver only.

## How capture runs

| Piece | Where | Does |
| --- | --- | --- |
| `entrypoints/capture-hook.ts` | page's main world, one per page | Wraps `fetch` and `XMLHttpRequest`, reads only responses a plugin's rules match, hands each to that plugin as a JSON string |
| `entrypoints/capture-runtime.ts` | each plugin's own user-script world | Gives the plugin bundle `cap`; keeps sightings in the page; sends saves, unsaves and who is signed in |
| plugin bundle | same world, after the runtime | Built by the backend from the plugin's `capture` export (`GET /api/capture/scripts/:id`) |
| `entrypoints/background.ts` | service worker | Pairs with the backend, registers scripts, checks and queues records, sends them in batches |
| `entrypoints/popup`, `entrypoints/options` | extension pages | The saver, setup and settings |

The store build on the same computer as Bookmarkio pairs by itself (its id is pinned by the manifest key). Firefox, Edge's store build and browsers on other computers pair with the 6-digit code from Bookmarkio's Settings, Devices, Pair a browser.
