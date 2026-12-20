import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { youtubeCreatedAt } from "../plugins/youtube";

const savedAt = "2025-04-01T12:00:00.000Z";
test.each([
  ["7d ago", "2025-03-25T12:00:00.000Z"],
  ["2 weeks ago", "2025-03-18T12:00:00.000Z"],
  ["Streamed 3 days ago", "2025-03-29T12:00:00.000Z"],
  ["1y", "2024-04-01T12:00:00.000Z"],
  ["3mo", "2025-01-01T12:00:00.000Z"],
  ["5h ago", "2025-04-01T07:00:00.000Z"],
  ["1m", "2025-04-01T11:59:00.000Z"],
  ["136M", undefined],
  ["136M views", undefined],
] as const)("publication age %s", (age, expected) => {
  expect(youtubeCreatedAt(age, savedAt)).toBe(expected);
});

test("backfill dates only missing YouTube rows relative to their saved time", () => {
  const home = mkdtempSync(join(tmpdir(), "youtube-dates-"));
  try {
    using db = new Database(join(home, "bookmarkest.db"));
    db.run("CREATE TABLE bookmarks (id TEXT PRIMARY KEY, plugin TEXT, saved_at TEXT, doc TEXT)");
    const insert = db.query("INSERT INTO bookmarks VALUES (?, ?, ?, ?)");
    const exact = "2025-03-31T03:12:45.000Z";
    for (const [id, plugin, publishedText, createdAt] of [
      ["a", "youtube", "7d ago"], ["b", "youtube", "136M"],
      ["c", "youtube", "1y", exact], ["d", "other", "3mo"],
    ] as const) {
      insert.run(id, plugin, savedAt, JSON.stringify({ meta: { publishedText }, createdAt }));
    }
    const run = () => {
      const result = Bun.spawnSync([process.execPath, "scripts/youtube-dates.ts"], {
        cwd: join(import.meta.dir, ".."), env: { ...process.env, BOOKMARKEST_HOME: home },
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    expect(run()).toBe("Updated 1; skipped unparseable 1");
    expect(db.query("SELECT json_extract(doc, '$.createdAt') FROM bookmarks ORDER BY id").values())
      .toEqual([["2025-03-25T12:00:00.000Z"], [null], [exact], [null]]);
    expect(run()).toBe("Updated 0; skipped unparseable 1");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("public backfill commits exact dates and stops at the first 429", () => {
  const home = mkdtempSync(join(tmpdir(), "youtube-watch-"));
  try {
    using db = new Database(join(home, "bookmarkest.db"));
    db.run("CREATE TABLE bookmarks (id TEXT PRIMARY KEY, plugin TEXT, saved_at TEXT, doc TEXT)");
    const insert = db.query("INSERT INTO bookmarks VALUES (?, 'youtube', ?, ?)");
    for (const id of ["dated", "meta", "json", "missing", "limited", "later"]) {
      insert.run(id, savedAt, JSON.stringify({ externalId: id, createdAt: id === "dated" ? savedAt : undefined }));
    }
    const result = Bun.spawnSync([process.execPath, "-e", `
      const { outbound } = await import("./src/outbound");
      outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
      Bun.sleep = async () => {}; // the 1s pause between requests
      const original = globalThis.fetch;
      globalThis.fetch = async url => {
        const id = new URL(url).searchParams.get("v");
        console.log(url.href);
        if (id === "limited") return new Response(null, { status: 429 });
        if (id === "meta") return new Response('<meta itemprop="uploadDate" content="2021-02-03">');
        if (id === "json") return new Response('<script>{"publishDate":"2022-01-01T01:00:00+01:00"}</script>');
        return new Response("No date");
      };
      try { await import("./scripts/youtube-dates.ts") } finally { globalThis.fetch = original }
    `, "--", "--watch-page"], {
      cwd: join(import.meta.dir, ".."), env: { ...process.env, BOOKMARKEST_HOME: home },
    });
    const output = result.stdout.toString() + result.stderr.toString();
    expect(output).toContain("429");
    expect(output).toContain("Updated 2; failed 2");
    expect(result.exitCode).toBe(1);
    expect(output.split("\n").filter(line => line.startsWith("https://"))).toEqual(
      ["meta", "json", "missing", "limited"].map(id => "https://www.youtube.com/watch?v=" + id));
    expect(db.query("SELECT json_extract(doc, '$.createdAt') FROM bookmarks ORDER BY rowid").values())
      .toEqual([[savedAt], ["2021-02-03T00:00:00.000Z"], ["2022-01-01T00:00:00.000Z"], [null], [null], [null]]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
