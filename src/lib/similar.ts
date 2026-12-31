// Cards that may say the same thing as a new one (TOD-327): an audit proposes again what was
// already done or refused when nobody notices. By the words of their titles only: cheap, and
// a title that says it otherwise is for the search.

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Words that say nothing of the subject, in French and English. */
const EMPTY = new Set(
  ("a au aux avec ce ces cette comme dans de des du elle en est et il la le les leur mais ne on ou par pas plus pour quand que qui sa sans se ses son sont sous sur un une vers " +
    "an and are as at be by for from in is it its no not of on or that the this to when with").split(" "),
);

/** The words of a title that count, without their accents nor a plural's ending. */
export function titleWords(title: string): Set<string> {
  // « [Idée] » or « [Bug] » in front says the kind, not the subject.
  const words = plain(title.replace(/^\s*\[[^\]]*\]/, "")).match(/[a-z0-9]+/g) ?? [];
  return new Set(words.filter((w) => !EMPTY.has(w) && (w.length > 1 || /\d/.test(w))).map((w) => (w.length > 4 ? w.replace(/[sx]$/, "") : w)));
}

/** From 0 (nothing in common) to 1 (the same words). */
export function likeness(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const shared = [...a].filter((w) => b.has(w)).length;
  // One word in common says little, unless it is all there is.
  if (shared < 2 && !(a.size === 1 && b.size === 1)) return 0;
  return (2 * shared) / (a.size + b.size);
}

const NEAR = 0.5;

/** The cards whose title is near `title`, nearest first. */
export function similarTo<T extends { title: string }>(title: string, cards: T[], limit = 5): T[] {
  const words = titleWords(title);
  return cards
    .map((card) => ({ card, near: likeness(words, titleWords(card.title)) }))
    .filter((c) => c.near >= NEAR)
    .sort((a, b) => b.near - a.near)
    .slice(0, limit)
    .map((c) => c.card);
}
