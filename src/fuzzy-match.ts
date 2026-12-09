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
