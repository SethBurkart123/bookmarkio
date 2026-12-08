const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#-]{1,}/gu) ?? []);
export type Row = { id: string; title: string; text: string; tags: string };
export type Suggestion = { id: string; title: string; tag: string; score: number };

export async function suggestTags(rows: Row[], tags: string[], semanticMatches?: (tag: string, limit: number) => Promise<{id:string}[]>) {
  const profiles = new Map<string, Map<string, number>>();
  for (const tag of tags) profiles.set(tag, new Map());
  if (!profiles.size && rows.every(row => row.tags === "[]")) return [];
  const frequency = new Map<string, number>();
  const candidates = new Map<Row, Set<string>>();
  for (const row of rows) {
    const terms = words(row.title + " " + row.text);
    for (const word of terms) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    if (row.tags === "[]") {
      candidates.set(row, terms);
      continue;
    }
    for (const tag of JSON.parse(row.tags) as string[]) {
      const profile = profiles.get(tag) ?? new Map<string, number>();
      for (const word of terms) profile.set(word, (profile.get(word) ?? 0) + 1);
      profiles.set(tag, profile);
    }
  }
  if (!candidates.size) return [];
  const scores = new Map<string, Suggestion>();
  const offer = (r: Row, tag: string, score: number) => {
    if (score > (scores.get(r.id)?.score ?? 0)) scores.set(r.id, { id: r.id, title: r.title || r.text.slice(0, 100) || r.id, tag, score });
  };
  for (const [word, count] of frequency) frequency.set(word, Math.log1p(rows.length / count));
  const idf = (word: string) => frequency.get(word) ?? Math.log1p(rows.length);
  const inverted = new Map<string, [string, number][]>();
  for (const [tag, profile] of profiles) {
    for (const word of words(tag)) profile.set(word, (profile.get(word) ?? 0) + 3);
    const weights = [...profile].map(([word, n]) => [word, Math.log1p(n) * idf(word)] as const);
    const norm = Math.sqrt(weights.reduce((s, [, w]) => s + w * w, 0));
    for (const [word, w] of weights) {
      const matches = inverted.get(word) ?? [];
      matches.push([tag, w / norm]);
      inverted.set(word, matches);
    }
  }
  for (const [row, terms] of candidates) {
    const total = new Map<string, number>();
    let sum = 0;
    for (const word of terms) {
      const w = idf(word);
      sum += w * w;
      for (const [tag, weight] of inverted.get(word) ?? []) total.set(tag, (total.get(tag) ?? 0) + w * weight);
    }
    for (const [tag, dot] of total) {
      const score = dot / Math.sqrt(sum);
      if (score >= 0.2) offer(row, tag, score);
    }
  }
  if (semanticMatches) {
    const byId = new Map(Array.from(candidates.keys(), r => [r.id, r]));
    for (const tag of profiles.keys()) {
      const hits = await semanticMatches(tag, 12);
      hits.forEach(({ id }, rank) => {
        const row = byId.get(id);
        if (row) offer(row, tag, 0.5 / (1 + rank / 10));
      });
    }
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 100);
}

export function tagSpelling(known: string[]) {
  const spelling = new Map(known.map(t => [t.toLowerCase(),t]));
  return (tag: string) => {
    const clean = tag.trim(), key = clean.toLowerCase();
    if (!spelling.has(key)) spelling.set(key,clean);
    return spelling.get(key)!;
  };
}
