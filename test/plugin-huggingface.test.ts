import { afterAll, expect, test } from "bun:test";
import type { Bookmark, LinkMeta } from "../src/contracts";
import { outbound } from "../src/outbound";
import huggingface, { readme, type Meta } from "../plugins/huggingface";

// Shapes copied from huggingface.co/api/{models,datasets,spaces}/<id>; content invented.
const API: Record<string, object> = {
  "models/acme/tiny-llm": {
    id: "acme/tiny-llm", author: "acme", pipeline_tag: "text-generation", library_name: "transformers",
    tags: ["transformers", "safetensors", "text-generation", "en", "license:apache-2.0", "region:us"],
    likes: 1234, downloads: 98765, lastModified: "2024-02-01T10:00:00.000Z", createdAt: "2023-05-01T09:00:00.000Z",
  },
  "datasets/acme/teacups": {
    id: "acme/teacups", author: "acme", tags: ["task_categories:text-classification", "language:en", "license:mit", "size_categories:1K<n<10K"],
    likes: 12, downloads: 3456, lastModified: "2024-03-01T10:00:00.000Z", createdAt: "2023-06-01T09:00:00.000Z",
  },
  "spaces/acme/demo": {
    id: "acme/demo", author: "acme", sdk: "gradio", tags: ["gradio", "region:us"], likes: 7,
    lastModified: "2024-04-01T10:00:00.000Z", createdAt: "2023-07-01T09:00:00.000Z", runtime: { stage: "RUNNING", hardware: { current: "cpu-basic" } },
  },
};
const README = "---\nlicense: mit\ntags:\n- demo\n---\n\n# Tiny LLM\n\nA [small](https://x.test) model\nfor **teacups**. <img src=x>\n\n```python\nprint(1)\n```\n\n| a | b |\n|---|---|\n";

const realFetch = globalThis.fetch;
const requested: string[] = [];
let answer = (url: URL): Response => {
  const raw = url.pathname.match(/^\/(.+)\/raw\/main\/README\.md$/);
  if (raw) return new Response(README);
  const body = API[url.pathname.replace(/^\/api\//, "")];
  return body ? Response.json(body) : new Response('{"error":"Repository not found"}', { status: 401 });
};
globalThis.fetch = (async (url: string | URL) => {
  requested.push(String(url));
  return answer(new URL(url));
}) as typeof fetch;
outbound.allowPrivate = true; // the stubbed fetch answers; skip the DNS check
afterAll(() => {
  globalThis.fetch = realFetch;
});

const page: LinkMeta = { url: "", title: "Page title", siteName: "Hugging Face", description: "Page description" };
const claim = (href: string) => huggingface.fromUrl(new URL(href), page);

test.each([
  ["https://huggingface.co/acme/tiny-llm", "acme/tiny-llm", "models/acme/tiny-llm"],
  ["https://huggingface.co/acme/tiny-llm/tree/main", "acme/tiny-llm", "models/acme/tiny-llm"],
  ["https://huggingface.co/datasets/acme/teacups/viewer", "datasets/acme/teacups", "datasets/acme/teacups"],
  ["https://www.huggingface.co/spaces/acme/demo", "spaces/acme/demo", "spaces/acme/demo"],
])("%s is %s", async (href, id, api) => {
  const item = (await claim(href))!;
  expect(item.externalId).toBe(id);
  expect(item.url).toBe(`https://huggingface.co/${id}`);
  expect(item.author).toBe("acme");
  expect(requested).toContain(`https://huggingface.co/api/${api}`);
  expect(requested).toContain(`https://huggingface.co/${id}/raw/main/README.md`);
  expect(item.text).toContain("A small model for teacups.");
});

test("meta for each kind", async () => {
  expect((await claim("https://huggingface.co/acme/tiny-llm"))!.meta).toEqual({
    kind: "model", task: "text-generation", library: "transformers", license: "apache-2.0", likes: 1234, downloads: 98765,
    updatedAt: "2024-02-01T10:00:00.000Z", tags: ["safetensors", "en"], stage: undefined,
    card: [{ text: "Tiny LLM", kind: "heading" }, { text: "A small model for teacups." }, { text: "print(1)", kind: "code" }],
  } satisfies Meta);
  expect((await claim("https://huggingface.co/datasets/acme/teacups"))!.meta).toMatchObject({ kind: "dataset", task: "text-classification", license: "mit", tags: [] });
  expect((await claim("https://huggingface.co/spaces/acme/demo"))!.meta).toMatchObject({ kind: "space", library: "gradio", stage: "running", tags: [] });
});

test("readme keeps headings, prose and code, drops front matter, HTML and tables", () => {
  expect(readme("---\na: 1\n---\n## Use\nHello <b>there</b>\n\n- one\n  - two")).toEqual([{ text: "Use", kind: "heading" }, { text: "Hello there" }, { text: "- one\n  - two" }]);
});

test("other links pass without a request; unknown repos fall through", async () => {
  requested.length = 0;
  for (const href of ["https://example.com/acme/tiny-llm", "https://huggingface.co/papers/2401.01234", "https://huggingface.co/docs/transformers", "https://huggingface.co/blog/some-post", "https://huggingface.co/models", "https://huggingface.co/spaces", "https://huggingface.co/datasets/acme", "https://huggingface.co/"])
    expect(await claim(href)).toBeUndefined();
  expect(requested).toEqual([]);
  expect(await claim("https://huggingface.co/acme/missing")).toBeUndefined();
});

test("a failing API falls back to the page", async () => {
  for (const fail of [() => new Response("busy", { status: 503 }), () => { throw new Error("offline"); }, () => new Response("{}")]) {
    answer = fail;
    expect(await claim("https://huggingface.co/acme/tiny-llm")).toMatchObject({ externalId: "acme/tiny-llm", url: "https://huggingface.co/acme/tiny-llm", title: "Page title", text: "Page description" });
  }
});

test("render escapes hostile text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const meta: Meta = { kind: "space", task: hostile, library: hostile, license: hostile, tags: [hostile], stage: hostile, card: [{ text: hostile }, { text: hostile, kind: "code" }, { text: hostile, kind: "heading" }] };
  const b: Bookmark = { id: "a:1", accountId: "a", plugin: "huggingface", externalId: "1", url: "https://huggingface.co/a/b", title: hostile, author: hostile, text: "", savedAt: "", attachments: [], meta, collections: [], tags: [] };
  for (const view of ["card", "detail"] as const) {
    const out = String(huggingface.render(b, view));
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  }
});
