import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import stackexchange, { type Meta } from "../plugins/stackexchange";
import { readPlugin, renderHtml, renderView } from "./plugin-helper";

// Synthetic responses in the shape of /2.3/questions/{id} and /answers?filter=withbody.
const owner = (name: string) => ({ display_name: name, profile_image: "https://i.sstatic.net/avatar.png", user_type: "registered" });
const question = {
  question_id: 101, title: "Why does &lt;b&gt; tilt &#39;left&#39;?", tags: ["css", "layout"], score: 42, answer_count: 2, view_count: 12345,
  accepted_answer_id: 202, creation_date: 1700000000, owner: owner("Ada &amp; Co"), link: "https://stackoverflow.com/questions/101/why",
  body: '<p>It tilts <code>&lt;b&gt;</code>. <a href="javascript:alert(1)">bad</a> <a href="/q/5">rel</a></p>\n<pre class="lang-js"><code>if (a &lt; b) {\n  go();\n}\n</code></pre>\n<div class="snippet"><ul><li>one</li><li>two<script>x()</script></li></ul></div><img src="https://i.sstatic.net/pic.png" alt="pic" onerror="x()">',
};
const answer = (id: number, score: number, accepted: boolean) => ({
  answer_id: id, question_id: 101, is_accepted: accepted, score, creation_date: 1700000500, owner: owner(`User ${id}`), body: `<p>Answer ${id}</p>`,
});

let requests: string[] = [];
let failing = false;
const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: URL) => {
  const url = String(input);
  requests.push(url);
  if (failing) return Response.json({ error_id: 502, error_name: "throttle_violation" }, { status: 400 });
  if (url.includes("/questions/101/answers")) return Response.json({ items: [answer(203, 90, false), answer(202, 50, true)] });
  if (url.includes("/questions/101")) return Response.json({ items: [question] });
  return Response.json({ items: [answer(202, 50, true)] });
}) as typeof globalThis.fetch);
afterEach(() => {
  requests = [];
  failing = false;
});
afterAll(() => fetch.mockRestore());

const page = (url: string): LinkMeta => ({ url, title: "css - Why does it tilt - Stack Overflow", siteName: "Stack Overflow", description: "From the page" });
const claim = (href: string) => readPlugin(stackexchange, href, page(href));
const bookmark = (item: Awaited<ReturnType<typeof claim>>) =>
  ({ ...item!, id: "x", accountId: "a", plugin: "stackexchange", savedAt: "", attachments: item!.attachments ?? [], meta: item!.meta!, collections: [], tags: [] }) as Bookmark<Meta>;

test("question links become one item with the accepted answer first", async () => {
  for (const href of ["https://stackoverflow.com/questions/101/why-does", "https://www.stackoverflow.com/q/101/77"]) {
    const item = await claim(href);
    const m = item!.meta as Meta;
    expect(item).toMatchObject({ externalId: "stackoverflow.com/q/101", url: "https://stackoverflow.com/q/101", title: "Why does <b> tilt 'left'?", author: "Ada & Co" });
    expect(m.answers.map((a) => a.id)).toEqual([202, 203]);
    expect(m.question).toMatchObject({ answers: 2, views: 12345, accepted: true, tags: ["css", "layout"] });
    expect(item!.text).toContain("if (a < b) {\n  go();\n}");
    expect(item!.attachments).toMatchObject([{ type: "image", url: "https://i.sstatic.net/pic.png", alt: "pic" }]);
    expect(requests).toHaveLength(2);
    requests = [];
  }
});

test("answer links make that answer the focal item", async () => {
  for (const href of ["https://math.stackexchange.com/a/202/9", "https://math.stackexchange.com/questions/101/why#202"]) {
    const item = await claim(href);
    expect(item).toMatchObject({ externalId: "math.stackexchange.com/a/202", url: "https://math.stackexchange.com/a/202", author: "User 202" });
    expect((item!.meta as Meta).focus).toBe(202);
    expect(requests[0]).toContain("answers/202?site=math.stackexchange.com");
    expect(requests).toHaveLength(2);
    requests = [];
  }
});

test("foreign hosts pass without a request", async () => {
  for (const href of ["https://example.com/questions/1", "https://api.stackexchange.com/questions/1", "https://stackoverflow.com/users/1", "https://notstackoverflow.com/q/1"]) {
    expect(stackexchange.match?.(new URL(href))).toBeFalsy();
    expect(await claim(href)).toBeUndefined();
  }
  expect(requests).toEqual([]);
});

test("a throttled API falls back to the page", async () => {
  failing = true;
  const item = await claim("https://superuser.com/q/101");
  expect(item).toMatchObject({ externalId: "superuser.com/q/101", title: "css - Why does it tilt - Stack Overflow", text: "From the page" });
  expect(renderHtml(stackexchange, bookmark(item), "card")).toContain("From the page");
});

test("render rebuilds bodies from known tags and escapes text", async () => {
  const item = await claim("https://stackoverflow.com/q/101");
  item!.meta!.question = { ...(item!.meta as Meta).question, title: '<img src=x onerror="alert(1)">' };
  for (const view of ["card", "detail"] as const) {
    expect(renderView(stackexchange, bookmark(item), view).blocks.length).toBeGreaterThan(0);
    const out = renderHtml(stackexchange, bookmark(item), view);
    expect(out).not.toContain("<img src=x");
    expect(out).not.toMatch(/onerror="|<script|javascript:|class="snippet"/);
  }
  const detail = renderHtml(stackexchange, bookmark(item), "detail");
  expect(detail).toContain("<pre><code>if (a &lt; b) {\n  go();\n}\n</code></pre>");
  expect(detail).toContain('<a href="https://stackoverflow.com/q/5" rel="noreferrer">rel</a>');
  expect(detail).toContain("<ul><li>one</li><li>twox()</li></ul><img src=\"https://i.sstatic.net/pic.png\" alt=\"pic\" loading=\"lazy\" />");
});
