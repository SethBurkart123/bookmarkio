import { near } from "../plugins/fuzzy";

/** Literal substrings win; longer query words can each have one typo. */
export function settingMatch(label: string, query: string): number {
  const text = label.toLowerCase();
  if (text.includes(query)) return 2;
  const terms = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return terms.length && terms.every(term => words.some(word =>
    word.startsWith(term) || (term.length >= 4 && near(term, word))
  )) ? 1 : 0;
}
