import { definePackagePlugin, html, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

const LINK = /^\/project\/([^/]+)(?:\/[^/]+)?\/?$/;

const web = (u?: string) => (u && /^https?:\/\//.test(u) ? u : undefined);
const last = (classifiers: string[], kind: string) =>
  classifiers.filter((c) => c.startsWith(`${kind} ::`)).map((c) => c.split(" :: ").at(-1)!);

/** Python packages from their pypi.org page, read from PyPI's JSON API. */
export default definePackagePlugin({
  id: "pypi",
  name: "PyPI",
  site: "https://pypi.org",
  match(url) {
    const path = /^(www\.)?pypi\.org$/.test(url.hostname) ? url.pathname.match(LINK)?.[1] : undefined;
    return path ? decodeURIComponent(path).toLowerCase().replace(/[-_.]+/g, "-") : undefined; // PEP 503 name
  },
  canonicalUrl: (id) => `https://pypi.org/project/${id}/`,
  install: (name) => `pip install ${name}`,
  async load(id, ctx) {
    const { info: i, urls } = await ctx.json<any>(`https://pypi.org/pypi/${id}/json`);
    const classifiers: string[] = i.classifiers ?? [];
    const links: Record<string, string> = i.project_urls ?? {};
    const readme: string = typeof i.description === "string" && i.description !== "UNKNOWN" ? i.description : "";
    const base = `https://pypi.org/project/${id}/`;
    const type = i.description_content_type?.split(";")[0]?.trim();
    const rendered = type === "text/x-rst" && readme ? await ctx.text(base).catch(() => "") : "";
    const rich = ctx.article(rendered, base, { html: true, selector: ".project-description" });
    const plain = type === "text/plain" || type === "text/x-rst";
    const content = rich.content
      ? rich
      : plain
        ? ctx.article(String(html`<div>${readme.split(/\n\s*\n/).map((p) => html`<p>${p}</p>`)}</div>`), base, { html: true })
        : ctx.article(readme, base);
    const tags = [
      ...new Set(
        i.keywords
          ? i.keywords.split(i.keywords.includes(",") ? "," : " ").map((k: string) => k.trim()).filter(Boolean)
          : last(classifiers, "Topic"),
      ),
    ] as string[];
    const author = (i.author || i.author_email || "").split(",")[0].replace(/\s*<.*$/, "");
    return {
      title: i.name,
      author: author.includes("@") ? undefined : author || undefined,
      createdAt: urls?.[0]?.upload_time_iso_8601,
      attachments: content.attachments,
      meta: {
        name: i.name,
        version: i.version,
        description: i.summary || undefined,
        license: i.license_expression || (i.license?.length <= 40 && i.license) || last(classifiers, "License").at(-1),
        repository: web(Object.entries(links).find(([k]) => /source|repo|code|github/i.test(k))?.[1]),
        homepage: web(links.Homepage ?? links.homepage ?? i.home_page),
        tags,
        content: content.content,
      },
    };
  },
});
