/**
 * Why a live page's socket closed, for every server and client of the collab protocol (sync-server/collab.ts,
 * src/collab/local.ts, ui/notes/live.ts). Each side reads these, never a bare number.
 */
export const CLOSE = {
  /** The session ended (sign-out, a new password, a removed device): the app's sign-in state takes over. */
  signedOut: 4401,
  /** This person's role on the page changed: reconnect to get the new one. */
  accessChanged: 4403,
  /** The page was deleted: someone it was shared with can't come back to it. */
  pageDeleted: 4404,
  /** The page's document was replaced under the editor: start over from the room's copy. */
  reload: 4409,
  /** The account is gone. */
  accountDeleted: 4410,
} as const;
