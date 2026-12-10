import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import github from "../plugins/github";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic fixtures in the shape of api.github.com.
const user = { login: "octo-dev", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" };
const api: Record<string, unknown> = {
  "/repos/acme/widget": { name: "widget", full_name: "acme/widget", owner: user, description: "Tiny widgets", language: "TypeScript", stargazers_count: 1234,
    forks_count: 56, open_issues_count: 7, license: { spdx_id: "MIT" }, topics: ["ui", "widgets"], pushed_at: "2026-11-01T00:00:00Z", created_at: "2024-01-01T00:00:00Z" },
  "/repos/acme/widget/readme": "# Widget\n\nMakes widgets.",
  "/repos/acme/widget/issues/12": { number: 12, title: "Crash <img src=x onerror=alert(1)>", state: "closed", draft: false, user, comments: 3,
    labels: [{ name: "bug", color: "d73a4a" }], body: "Steps", created_at: "2026-02-03T00:00:00Z", pull_request: { merged_at: "2026-02-04T00:00:00Z" } },
  "/repos/acme/widget/issues/13": { number: 13, title: "Docs", state: "open", user, comments: 0, labels: [], body: null, created_at: "2026-02-05T00:00:00Z" },
  "/repos/acme/widget/releases/tags/v1.0": { name: "First", tag_name: "v1.0", author: user, body: "Notes", published_at: "2026-03-01T00:00:00Z" },
  "/gists/aa11bb22cc33dd44ee55": { description: "", owner: user, created_at: "2026-04-01T00:00:00Z",
    files: { "a.ts": { filename: "a.ts", content: Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") }, "b.md": { filename: "b.md", content: "x" } } },
};
const realFetch = globalThis.fetch;
const allowPrivate = outbound.allowPrivate;
const requested: string[] = [];
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  const body = api[new URL(url).pathname.toLowerCase()]; // the real API ignores case
  return body === undefined ? new Response("", { status: 403 }) : typeof body === "string" ? new Response(body) : Response.json(body);
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
  outbound.allowPrivate = allowPrivate;
});

const page = (url: string): LinkMeta => ({ url, title: "Page title", siteName: "GitHub", description: "Page text", image: "https://example.com/og.png" });
const from = (href: string) => readPlugin(github, href, page(href));

test("a repository, with its README's first lines", async () => {
  const item = (await from("https://github.com/Acme/widget.git"))!;
  expect(item).toMatchObject({ externalId: "acme/widget", url: "https://github.com/Acme/widget", title: "widget", author: "octo-dev", text: "Tiny widgets" });
  expect(item.meta).toMatchObject({ kind: "repo", stars: 1234, license: "MIT", topics: ["ui", "widgets"], readme: "# Widget\n\nMakes widgets." });
});

test("issues and pull requests share one id; a merged pull is canonical under /pull", async () => {
  const pull = (await from("https://github.com/acme/widget/issues/12"))!;
  expect(pull).toMatchObject({ externalId: "acme/widget#12", url: "https://github.com/acme/widget/pull/12" });
  expect(pull.meta).toMatchObject({ kind: "pull", state: "merged", comments: 3, labels: [{ name: "bug", color: "d73a4a" }] });
  expect((await from("https://github.com/acme/widget/pull/12/files"))!.externalId).toBe("acme/widget#12");
  expect((await from("https://github.com/acme/widget/issues/13"))!.meta).toMatchObject({ kind: "issue", state: "open" });
});

test("a release and a gist", async () => {
  expect(await from("https://github.com/acme/widget/releases/tag/v1.0")).toMatchObject({ externalId: "acme/widget@v1.0", title: "First", meta: { tag: "v1.0" } });
  const gist = (await from("https://gist.github.com/octo-dev/AA11bb22cc33dd44ee55"))!;
  expect(gist).toMatchObject({ externalId: "gist:aa11bb22cc33dd44ee55", title: "a.ts", meta: { files: ["a.ts", "b.md"] } });
  expect((gist.meta as { code: string }).code.split("\n")).toHaveLength(30);
});

test("foreign links pass without a request; a failing API falls back to the page", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/acme/widget", "https://github.com/topics/ui", "https://github.com/acme", "https://github.com/acme/widget/tree/main"]) {
    expect(github.match?.(new URL(href))).toBeFalsy();
    expect(await from(href)).toBeUndefined();
  }
  expect(requested).toEqual([]);
  expect(await from("https://github.com/acme/gone")).toMatchObject({ externalId: "acme/gone", title: "Page title", text: "Page text", attachments: [{ url: "https://example.com/og.png" }] });
});

test("render escapes hostile text", async () => {
  const item = (await from("https://github.com/acme/widget/pull/12"))!;
  const b = { ...item, id: "github:1", accountId: "github", plugin: "github", savedAt: "", attachments: [], meta: item.meta!, collections: [], tags: [] } as Bookmark;
  for (const view of ["card", "detail"] as const) {
    expect(renderView(github, b, view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(github, b, view);
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  }
});
