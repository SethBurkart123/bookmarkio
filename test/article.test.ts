import { expect, test } from "bun:test";
import { articleHtml } from "../ui/article.ts";

test("archived Markdown renders without raw HTML or unsafe URLs, images from their saved copy", () => {
  const html = articleHtml(
    `<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[js](javascript:alert(1)) [ok](https://a.com/?q="x") <b>bold</b> **real**\n\n![p](https://cdn.com/a.png) ![d](data:image/png;base64,AA)`,
    [{ type: "image", url: "https://cdn.com/a.png", path: "abc/a.png" }],
  );
  expect(html).not.toMatch(/<script|onerror|javascript:|data:|<b>/);
  expect(html).toContain('<a href="https://a.com/?q=%22x%22"');
  expect(html).toContain("<strong>real</strong>");
  expect(html).toContain('<img src="/media/abc/a.png" alt="p"');
});
