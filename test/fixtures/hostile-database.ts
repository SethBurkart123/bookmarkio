// Content a database has to survive: long unbroken titles, URLs and handles, emoji, right-to-left and combining text,
// many tags and options, empty and huge values. Shared by the database unit tests and the layout check in test/heavy.
import type { Bookmark, Database } from "../../src/contracts";

const LONG = "Supercalifragilisticexpialidocious".repeat(6); // 204 letters, no break
const URL_LONG = `https://example.com/${"a-very-long-path-segment/".repeat(12)}?q=${"x".repeat(80)}`;
const ZALGO = "Z̷̢̧̛̘̯͎̤̹̤̓̈́͑̊̈́͒ͅa̸̡̛͙̳̼̣̓̀̓̋l̵̛̤̺͓̈́͂̋ģ̴̛̺̮̜̈́̀͝ő̷̧̫̰̖̓";
const RTL = "مرحبا بالعالم، هذا عنوان طويل جدا يحتوي على كلمات كثيرة ومزيج English בעברית גם";
const EMOJI = "👩‍👩‍👧‍👦🏳️‍🌈🧑🏽‍💻".repeat(12);
export const HANDLE = `Sudhendra | thelightningemperor ⚡ (@wthagi_${"x".repeat(40)})`;
export const LONG_OPTION = `An option name that goes on and on ${"and on ".repeat(16)}`.slice(0, 200);
export const LONG_TAG = `tag-${"verylongtagname".repeat(6)}`;

const base = (i: number, over: Partial<Bookmark>): Bookmark => ({
  id: `web:hostile-${i}`,
  plugin: "web",
  accountId: "web",
  externalId: `hostile-${i}`,
  url: `https://example.com/hostile-${i}`,
  savedAt: new Date(Date.UTC(2026, 11, 20 - i)).toISOString(),
  collections: ["Added"],
  tags: [],
  attachments: [],
  meta: {},
  text: "",
  ...over,
});

/** Bookmarks with the worst a post can bring. */
export const HOSTILE_BOOKMARKS: Bookmark[] = [
  base(0, { title: LONG, author: HANDLE, text: LONG, tags: [LONG_TAG, "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] }),
  base(1, { title: URL_LONG, url: URL_LONG, author: "@" + "handle".repeat(20), text: URL_LONG }),
  base(2, { title: ZALGO.repeat(8), author: ZALGO, text: ZALGO.repeat(20) }),
  base(3, { title: RTL, author: RTL, text: RTL.repeat(4) }),
  base(4, { title: EMOJI, author: EMOJI.slice(0, 40), text: EMOJI }),
  base(5, { title: "", author: "", text: "" }),
  base(6, { title: "Line one\nline two\n\n\nline five", author: "   ", text: "\t\t" }),
];

/** Page titles a database's own rows can have. */
export const HOSTILE_TITLES = [LONG, URL_LONG, ZALGO.repeat(6), RTL, EMOJI, "", "   ", "<script>alert(1)</script>"];

/** A database over those bookmarks and pages, with properties and values that push every view. Property ids are fixed. */
export function hostileDatabase(pageIds: string[]): Database {
  const options = [LONG_OPTION, ...Array.from({ length: 20 }, (_, i) => `Option ${i + 1}`)].map((value, i) => ({ value, color: (["blue", "green", "orange", "purple", "pink", "teal", "yellow", "red", "gray"] as const)[i % 9] }));
  const values: Database["values"] = {};
  const rows = [...HOSTILE_BOOKMARKS.map((b) => `bookmark:${b.id}`), ...pageIds.map((id) => `page:${id}`)];
  rows.forEach((key, i) => {
    values[key] = {
      sel: options[i % 3 === 0 ? 0 : (i % options.length)]!.value,
      multi: i % 2 ? options.map((o) => o.value) : [LONG_OPTION],
      text: i % 3 === 0 ? LONG : i % 3 === 1 ? RTL : ZALGO,
      num: [1e21, -0.000000001, 123456789012345680000, 0, -987654321.123456][i % 5],
      when: ["9999-12-31", "0001-01-01", "2026-12-21", "2026-12-20"][i % 4],
      end: ["2027-06-30", "2026-12-28"][i % 2],
      link: URL_LONG,
      done: i % 2 === 0,
    };
  });
  return {
    sources: [],
    items: HOSTILE_BOOKMARKS.map((b) => b.id),
    properties: [
      { id: "sel", name: `Select ${"with a very long property name ".repeat(4)}`.slice(0, 200), type: "select", options },
      { id: "multi", name: "Many", type: "multi", options },
      { id: "text", name: "Text", type: "text" },
      { id: "num", name: "Number", type: "number" },
      { id: "when", name: "When", type: "date" },
      { id: "end", name: "Until", type: "date" },
      { id: "link", name: "Link", type: "url" },
      { id: "done", name: "Done", type: "checkbox" },
    ],
    values,
    views: [
      { id: "table", name: `Table ${"with a long view name ".repeat(5)}`.slice(0, 200), layout: "table", hidden: [] },
      { id: "board", name: "Board", layout: "board", group: "sel", hidden: [] },
      { id: "gallery", name: "Gallery", layout: "gallery", hidden: [] },
      { id: "list", name: "List", layout: "list", hidden: [] },
      { id: "chart", name: "Chart", layout: "chart", chart: { type: "bar", x: "sel" } },
      { id: "pie", name: "Pie", layout: "chart", chart: { type: "pie", x: "multi" } },
      { id: "timeline", name: "Timeline", layout: "timeline", timeline: { start: "when", end: "end", zoom: "month", table: true } },
    ],
  };
}
