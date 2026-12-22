// What an uploaded file is saved as: shared so the desktop and the sync server make the same bookmark from the same bytes.
import type { Bookmark } from "../contracts";

/** The files plugin's account id and media folder. */
export const FILES = "files";
// What the UI and plugins show from saved media; SVG can run script, so it is not here. PDFs open in the browser's own viewer.
export const PASSIVE = /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm)|application\/pdf|text\/plain)(;|$)/;
const MAX_TEXT = 200_000; // characters of an uploaded file's text kept for search

/** The `tags` form field: comma separated, repeated, or both. */
export const uploadTags = (values: unknown[]) => values.flatMap((v) => (typeof v === "string" ? v.split(",") : [])).map((t) => t.trim()).filter(Boolean);

/** The client's name never reaches the path; it gives only the extension. */
export function uploadPath(file: Blob, name: string, sha: string) {
  const ext = file.type === "application/pdf" ? "pdf" : name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase() ?? "bin";
  return `${FILES}/${sha}.${ext}`;
}

export async function fileBookmark(file: Blob, name: string, sha: string): Promise<Bookmark> {
  const path = uploadPath(file, name, sha);
  const text = file.type.startsWith("text/") || /\.(md|markdown|txt)$/i.test(name) ? (await file.text()).slice(0, MAX_TEXT) : "";
  const kind = PASSIVE.test(file.type) ? file.type.split("/")[0] : undefined; // an SVG is a download, not an image
  const type = kind === "image" || kind === "video" ? kind : "other";
  return {
    id: `${FILES}:${sha}`, accountId: FILES, plugin: FILES, externalId: sha, url: `/media/${path}`, title: name, text,
    savedAt: new Date().toISOString(), attachments: [{ type, url: `/media/${path}`, path, bytes: file.size }],
    meta: { name, type: file.type, bytes: file.size }, collections: ["Added"], tags: [],
  };
}
