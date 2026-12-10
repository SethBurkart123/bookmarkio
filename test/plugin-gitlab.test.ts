import { afterAll, expect, test } from "bun:test";
import type { Bookmark } from "../src/contracts";
import { outbound } from "../src/outbound";
import gitlab, { type Meta } from "../plugins/gitlab";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Shapes copied from gitlab.com/api/v4; content invented.
const PROJECT = { id: 7, name: "teacup", path_with_namespace: "cups/sub/teacup", description: "Folds teacups", star_count: 12, forks_count: 3, topics: ["cups"], last_activity_at: "2024-02-01T00:00:00Z", created_at: "2024-01-01T00:00:00Z", web_url: "https://gitlab.com/cups/sub/teacup", namespace: { full_path: "cups/sub" } };
const ISSUE = { id: 99, iid: 4, title: "Handle breaks", description: "It cracks", state: "opened", labels: ["bug"], user_notes_count: 2, author: { username: "ada" }, created_at: "2024-01-02T00:00:00Z", updated_at: "2024-01-03T00:00:00Z", web_url: "https://gitlab.com/cups/sub/teacup/-/issues/4" };

const realFetch = globalThis.fetch;
const requests: string[] = [];
let fail = false;
outbound.allowPrivate = true;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  requests.push(url);
  if (fail) return new Response("", { status: 500 });
  return Response.json(url.includes("/issues/") || url.includes("/merge_requests/") ? ISSUE : PROJECT);
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page = { url: "", siteName: "GitLab", title: "Page title", description: "Page text" };

test("project", async () => {
  expect(gitlab.match?.(new URL("https://gitlab.com/cups/sub/teacup"))).toBeTruthy();
  const item = await readPlugin(gitlab, "https://gitlab.com/cups/sub/teacup", page);
  expect(requests.at(-1)).toBe("https://gitlab.com/api/v4/projects/cups%2Fsub%2Fteacup");
  expect(item?.externalId).toBe("project:7");
  expect((item?.meta as Meta).stars).toBe(12);
});

test("issue and merge request", async () => {
  const issue = await readPlugin(gitlab, "https://gitlab.com/cups/sub/teacup/-/issues/4", page);
  expect((issue?.meta as Meta).state).toBe("opened");
  await readPlugin(gitlab, "https://gitlab.com/cups/sub/teacup/-/merge_requests/4", page);
  expect(requests.at(-1)).toEndWith("/merge_requests/4");
});

test("foreign host makes no request", async () => {
  const n = requests.length;
  expect(gitlab.match?.(new URL("https://example.com/a/b"))).toBeFalsy();
  expect(await readPlugin(gitlab, "https://example.com/a/b", page)).toBeUndefined();
  expect(requests.length).toBe(n);
});

test("falls back to the page when the API fails", async () => {
  fail = true;
  const item = await readPlugin(gitlab, "https://gitlab.com/cups/teacup", page);
  fail = false;
  expect(item?.title).toBe("Page title");
});

test("render escapes", () => {
  const b: Bookmark<Meta> = { id: "gitlab:1", accountId: "gitlab", plugin: "gitlab", externalId: "project:1", url: "https://gitlab.com/a/b", title: "<img onerror=x>", text: "", savedAt: "", attachments: [], meta: { kind: "project", project: "a/b" }, collections: [], tags: [] };
  for (const mode of ["card", "detail"] as const) {
    expect(renderView(gitlab, b, mode).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(gitlab, b, mode);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
