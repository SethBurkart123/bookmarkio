// A database too big to draw all at once: thousands of saved posts from the library plus child pages, every row with a status,
// points, a date range and labels, and one view of each layout. Used by test/heavy/database-scale.test.ts.
import type { Bookmark } from "../../src/contracts.ts";

const WORDS = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu".split(" ");
const STATUSES = ["Todo", "Doing", "Done", "Blocked", "Later"] as const;
const COLORS = ["gray", "blue", "green", "red", "purple"] as const;

export const BIG_COLLECTION = "Big";

export function bigBookmarks(count: number): Bookmark[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `web:big-${i}`,
    plugin: "web",
    accountId: "web",
    externalId: `big-${i}`,
    url: `https://example.com/big/${i}`,
    title: `Big post ${i} ${WORDS[i % 12]} ${WORDS[(i * 7) % 12]}`,
    author: `Author ${i % 40}`,
    text: `Text of post ${i}`,
    savedAt: new Date(Date.UTC(2026, 11, 20) - i * 3_600_000).toISOString(),
    collections: [BIG_COLLECTION],
    tags: [WORDS[i % 5]!],
    attachments: [],
    meta: {},
  }));
}

const day = (d: number) => new Date(Date.UTC(2026, 11, 21) + d * 86_400_000).toISOString().slice(0, 10);

/** The database, reading `bookmarks` posts from the library and holding the given child pages, with values on every row. */
export function bigDatabase(bookmarks: number, pageIds: string[]) {
  const options = STATUSES.map((value, i) => ({ value, color: COLORS[i] }));
  const keys = [...Array.from({ length: bookmarks }, (_, i) => `bookmark:web:big-${i}`), ...pageIds.map((id) => `page:${id}`)];
  const values: Record<string, Record<string, unknown>> = {};
  keys.forEach((key, i) => {
    values[key] = { st: STATUSES[i % 5], pts: i % 13, due: day((i % 120) - 60), end: day((i % 120) - 50), tg: [STATUSES[i % 5], STATUSES[(i + 2) % 5]] };
  });
  return {
    sources: [{ id: "lib", kind: "library", filters: [{ plugin: "web", collection: BIG_COLLECTION }], limit: bookmarks }],
    items: [],
    properties: [
      { id: "st", name: "Status", type: "select", options },
      { id: "pts", name: "Points", type: "number" },
      { id: "due", name: "Due", type: "date" },
      { id: "end", name: "End", type: "date" },
      { id: "tg", name: "Labels", type: "multi", options },
    ],
    values,
    views: [
      { id: "t", name: "Table", layout: "table" },
      { id: "b", name: "Board", layout: "board", group: "st", hidden: [] },
      { id: "g", name: "Gallery", layout: "gallery" },
      { id: "l", name: "List", layout: "list", hidden: [] },
      { id: "c", name: "Chart", layout: "chart", chart: { type: "bar", x: "st" } },
      { id: "tl", name: "Timeline", layout: "timeline", timeline: { start: "due", end: "end", zoom: "month", table: true } },
    ],
  };
}
