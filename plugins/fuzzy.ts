import type { SearchEngine } from "../src/contracts";

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const docs = new Map<string, { title: Set<string>; body: Set<string> }>();

// One insertion, deletion, substitution or adjacent transposition.
export function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export const engine: SearchEngine = {
  id: "fuzzy",
  name: "Fuzzy",
  async index(bookmarks) {
    for (const b of bookmarks) docs.set(b.id, { title: new Set(words(b.title ?? "")), body: new Set(words(b.text)) });
  },
  async remove(ids) {
    for (const id of ids) docs.delete(id);
  },
  async query(text, limit) {
    const terms = [...new Set(words(text))];
    if (!terms.length) return [];
    const hits = [];
    for (const [id, { title, body }] of docs) {
      let score = 0;
      for (const term of terms) {
        if (title.has(term)) score += 4;
        else if (body.has(term)) score += 3;
        else if (term.length >= 3 && title.values().some(w => near(term, w))) score += 2;
        else if (term.length >= 3 && body.values().some(w => near(term, w))) score++;
        else { score = 0; break; }
      }
      if (score) hits.push({ id, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  },
};
