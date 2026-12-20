import type { Bookmark } from "./contracts";

// Saves of the kind people keep, rendered by their own plugins for the welcome to show before the library has any.
// The X posts are from made-up people; the video, the repository and the article are real.
const saved = (b: Omit<Bookmark, "id" | "accountId" | "savedAt" | "attachments" | "collections" | "tags"> & Partial<Bookmark>): Bookmark => ({
  id: `sample:${b.externalId}`,
  accountId: "sample",
  savedAt: "2026-12-18T09:12:00Z",
  attachments: [],
  collections: [],
  tags: [],
  ...b,
});

const post = (externalId: string, name: string, handle: string, text: string, createdAt: string, counts: Record<string, number>) =>
  saved({
    externalId,
    plugin: "x",
    url: `https://x.com/${handle}/status/${externalId}`,
    text,
    author: name,
    createdAt,
    collections: ["Bookmarks"],
    meta: { author: { name, handle, verified: false }, text, counts, media: [], entities: [] },
  });

export const SAMPLES: Bookmark[] = [
  post("1869012000000000001", "Ines Okafor", "inesbuilds", "Moved every bookmark I've ever made into one place this weekend. 4,212 of them. A thread on CSS grid from 2014 is still the best explanation I've read.", "2026-12-14T18:03:00Z", { replies: 38, reposts: 112, likes: 1904, bookmarks: 611, views: 88213 }),
  saved({
    externalId: "jNQXAC9IVRw",
    plugin: "youtube",
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    title: "Me at the zoo",
    text: "",
    author: "jawed",
    createdAt: "2005-04-24T03:31:52Z",
    attachments: [{ type: "image", url: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg", width: 480, height: 360 }],
    meta: { durationText: "0:19", isShort: false, isLive: false },
  }),
  post("1869012000000000002", "Tomás Reyes", "tomasreyes", "Every app I keep using past the first week has one thing in common: I never touch the mouse in it.", "2026-12-16T09:41:00Z", { replies: 12, reposts: 47, likes: 803, views: 31877 }),
  saved({
    externalId: "oven-sh/bun",
    plugin: "github",
    url: "https://github.com/oven-sh/bun",
    title: "oven-sh/bun",
    text: "Incredibly fast JavaScript runtime, bundler, test runner, and package manager – all in one",
    author: "oven-sh",
    meta: { kind: "repo", repo: "oven-sh/bun", avatar: "https://github.com/oven-sh.png", language: "Zig", license: "MIT", topics: ["bun", "javascript", "typescript", "bundler"] },
  }),
  post("1869012000000000003", "Priya Nair", "priyanair", "The best feature any app can have is an export button that works.", "2026-12-17T21:15:00Z", { replies: 64, reposts: 290, likes: 4102, views: 190455 }),
  saved({
    externalId: "Fitts's_law",
    plugin: "wikipedia",
    url: "https://en.wikipedia.org/wiki/Fitts%27s_law",
    title: "Fitts's law",
    text: "Fitts's law is a predictive model of human movement primarily used in human–computer interaction and ergonomics.",
    meta: { lang: "en", description: "Predictive model of human movement", extract: "Fitts's law is a predictive model of human movement primarily used in human–computer interaction and ergonomics.", disambiguation: false },
  }),
  saved({
    externalId: "Memex",
    plugin: "wikipedia",
    url: "https://en.wikipedia.org/wiki/Memex",
    title: "Memex",
    text: "The memex is a hypothetical electromechanical device described by Vannevar Bush in his 1945 article \"As We May Think\".",
    meta: { lang: "en", description: "Hypothetical proto-hypertext system", extract: "The memex is a hypothetical electromechanical device described by Vannevar Bush in his 1945 article \"As We May Think\".", disambiguation: false },
  }),
  post("1869012000000000005", "Hana Sato", "hanasato", "Found a bookmark from 2016 titled \"read later\". It was a 4 minute read. I read it. Growth.", "2026-12-19T12:20:00Z", { replies: 23, reposts: 158, likes: 2240, views: 64102 }),
  post("1869012000000000004", "Oskar Lindqvist", "oskarl", "Reading list update: read 3 articles this month, saved 41. Going great.", "2026-12-18T07:58:00Z", { replies: 91, reposts: 1320, likes: 15877, views: 702341 }),
];
