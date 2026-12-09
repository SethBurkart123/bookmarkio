/** Rows of an exported CSV including its header. Quoted fields may contain commas and line breaks. */
export function* csvRows(contents: string): Generator<string[], void> {
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = contents.charCodeAt(0) === 0xfeff ? 1 : 0; i < contents.length; i++) {
    const ch = contents[i]!;
    if (ch === '"') {
      if (quoted && contents[i + 1] === '"') { field += '"'; i++; }
      else if (quoted || !field) quoted = !quoted;
      else field += ch;
    } else if (!quoted && ch === ",") {
      row.push(field);
      field = "";
    } else if (!quoted && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && contents[i + 1] === "\n") i++;
      yield [...row, field];
      row = [];
      field = "";
    } else field += ch;
  }
  if (quoted) throw new Error("A quoted CSV field is missing its closing quote");
  if (row.length || field) yield [...row, field];
}

/** Match by column name so archives from different releases can add or reorder fields. */
export function* csvRecords(contents: string, required: string[]): Generator<Record<string, string>> {
  const rows = csvRows(contents);
  const header = rows.next().value;
  if (!header || !required.every(column => header.includes(column)))
    throw new Error(`Expected a CSV export with columns ${required.join(", ")}`);
  for (const row of rows) {
    if (row.every(field => !field)) continue;
    yield Object.fromEntries(header.map((key, i) => [key, row[i] ?? ""]));
  }
}
