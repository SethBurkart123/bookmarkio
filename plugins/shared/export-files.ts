import { unzipSync } from "fflate";

/** An extracted export file, or selected data files from its original ZIP. */
export async function* exportFiles(file: File, matches: (path: string) => boolean): AsyncGenerator<File> {
  if (!/\.zip$/i.test(file.name)) {
    yield file;
    return;
  }
  let total = 0;
  const files = unzipSync(await file.bytes(), { filter(entry) {
    if (entry.name.endsWith("/") || !matches(entry.name)) return false;
    total += entry.originalSize;
    if (total > 100 * 1024 * 1024) throw new Error("Selected export files exceed 100 MB. Import the extracted files separately.");
    return true;
  } });
  const entries = Object.entries(files);
  if (!entries.length) throw new Error("This ZIP contains no matching export files for this platform.");
  for (const [name, bytes] of entries) yield new File([new Uint8Array(bytes)], name);
}
