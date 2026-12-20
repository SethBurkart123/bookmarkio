import type { Bookmark } from "./contracts";
import posts from "./samples.json";

// Saves of the kind people keep, rendered by their own plugins for the welcome to show before the library has any.
// All real: samples.json holds saved posts with their images inlined, so they show with no network and no media folder.
const saved = (b: Omit<Bookmark, "id" | "accountId" | "savedAt" | "attachments" | "collections" | "tags"> & Partial<Bookmark>): Bookmark => ({
  id: `sample:${b.externalId}`,
  accountId: "sample",
  savedAt: "2026-12-18T09:12:00Z",
  attachments: [],
  collections: [],
  tags: [],
  ...b,
});

const post = (id: string) => {
  const found = (posts as unknown as Bookmark[]).find((b) => b.id === `sample:${id}`);
  if (!found) throw new Error(`No sample ${id}`); // samples.json and this list drifted apart
  return found;
};

// In this order the welcome's two edge columns alternate between kinds of post.
export const SAMPLES: Bookmark[] = [
  post("x:2026695550771540489"),
  post("youtube:r4V21_uUK8Y"),
  saved({
    externalId: "oven-sh/bun",
    plugin: "github",
    url: "https://github.com/oven-sh/bun",
    title: "oven-sh/bun",
    text: "Incredibly fast JavaScript runtime, bundler, test runner, and package manager – all in one",
    author: "oven-sh",
    meta: { kind: "repo", repo: "oven-sh/bun", avatar: "https://github.com/oven-sh.png", language: "Zig", license: "MIT", topics: ["bun", "javascript", "typescript", "bundler"] },
  }),
  post("reddit:t3_1scaxri"),
  post("x:1983233494575952138"),
  saved({
    externalId: "Fitts's_law",
    plugin: "wikipedia",
    url: "https://en.wikipedia.org/wiki/Fitts%27s_law",
    title: "Fitts's law",
    text: "Fitts's law is a predictive model of human movement primarily used in human–computer interaction and ergonomics.",
    meta: { lang: "en", description: "Predictive model of human movement", extract: "Fitts's law is a predictive model of human movement primarily used in human–computer interaction and ergonomics.", disambiguation: false },
  }),
  post("reddit:t3_1s7r7ke"),
  saved({
    externalId: "Memex",
    plugin: "wikipedia",
    url: "https://en.wikipedia.org/wiki/Memex",
    title: "Memex",
    text: "The memex is a hypothetical electromechanical device described by Vannevar Bush in his 1945 article \"As We May Think\".",
    meta: { lang: "en", description: "Hypothetical proto-hypertext system", extract: "The memex is a hypothetical electromechanical device described by Vannevar Bush in his 1945 article \"As We May Think\".", disambiguation: false },
  }),
];
