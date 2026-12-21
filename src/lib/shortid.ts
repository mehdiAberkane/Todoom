// Short ticket ids such as SOL-42: a prefix per board (its key) and a number
// per card, growing on each board. The number is stored on the card, the key
// on the board, so changing a key renames every id of the board at once.
//
// Two computers can create a card at the same moment and pick the same number.
// The rules below are deterministic: every computer looking at the same files
// fixes the clash the same way (the older card keeps the number, the newer one
// takes the next free one), so their writes agree instead of fighting.

import type { Board, Card } from "../types";

export const KEY_PATTERN = /^[A-Z][A-Z0-9]{0,5}$/;
const REF_PATTERN = /^([A-Za-z][A-Za-z0-9]{0,5})-(\d{1,6})$/;
const REFS_IN_TEXT = /\b([A-Z][A-Z0-9]{0,5})-(\d{1,6})\b/g;

const letters = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .trim();

/**
 * A key for a board from its name: the first three letters of a one-word name
 * (Solaris → SOL), the initials of a longer one (Mon projet perso → MPP); a
 * digit is added if another board already uses it.
 */
export function deriveKey(name: string, taken: Iterable<string>): string {
  const words = letters(name).split(/\s+/).filter(Boolean);
  let base = words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 4) : (words[0] ?? "").slice(0, 3);
  if (!/^[A-Z]/.test(base)) base = `T${base}`.slice(0, 4);
  if (base.length < 2) base = `${base}X`;
  const used = new Set([...taken].map((k) => k.toUpperCase()));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
}

type Keyed = Pick<Board, "id" | "name" | "key" | "createdAt" | "archivedAt"> & Pick<Partial<Board>, "formerKeys">;

const formerOf = (b: Pick<Partial<Board>, "formerKeys">) => (Array.isArray(b.formerKeys) ? b.formerKeys.filter((k) => typeof k === "string").map((k) => k.toUpperCase()) : []);

/**
 * The keys no board but `except` may take (TOD-277): every board's key, and the keys
 * boards had before, whose short ids still lead to them. Trash included.
 */
export function reservedKeys(boards: Pick<Partial<Board>, "id" | "key" | "formerKeys">[], except?: string): string[] {
  return [...new Set(boards.filter((b) => b.id !== except).flatMap((b) => [...(b.key ? [b.key.toUpperCase()] : []), ...formerOf(b)]))];
}

/** The board with its key changed: the key it leaves becomes a former key, the one it takes back stops being one (TOD-277). */
export function withKey<B extends Pick<Board, "key"> & Pick<Partial<Board>, "formerKeys">>(board: B, key: string): B {
  const next = key.toUpperCase();
  const old = board.key?.toUpperCase();
  if (old === next) return board;
  const former = [...formerOf(board), ...(old ? [old] : [])].filter((k, i, all) => k !== next && all.indexOf(k) === i);
  const { formerKeys: _, ...rest } = board;
  return { ...rest, key: next, ...(former.length ? { formerKeys: former } : {}) } as B;
}

/** Who keeps a key several boards carry: a board out of the trash first, then the oldest, then the smallest id. */
const holderFirst = (a: Keyed, b: Keyed) =>
  Number(!!a.archivedAt) - Number(!!b.archivedAt) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id);

/**
 * Keys carried by more than one board, case ignored (TOD-274): two computers giving
 * the same key at once, or a file changed by hand. Each with its boards, the one
 * keeping it first. The same answer on every computer.
 */
export function keyClashes(boards: Keyed[]): { key: string; boards: string[] }[] {
  const byKey = new Map<string, Keyed[]>();
  for (const b of boards) {
    const key = b.key?.trim().toUpperCase();
    if (key) byKey.set(key, [...(byKey.get(key) ?? []), b]);
  }
  return [...byKey]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, boards: [...list].sort(holderFirst).map((b) => b.id) }));
}

/** The board a key (any case) leads to: the one keeping it when several carry it, else the one that had it before (TOD-277). */
export function keyHolder<B extends Keyed>(boards: B[], key: string): B | undefined {
  const wanted = key.toUpperCase();
  return (
    boards.filter((b) => b.key?.toUpperCase() === wanted).sort(holderFirst)[0] ??
    boards.filter((b) => formerOf(b).includes(wanted)).sort(holderFirst)[0]
  );
}

/** A short id as the board it leads to writes it now: « AS-30 » → « TS-30 » once AS became TS; null when it leads nowhere. */
export function currentRef(boards: Keyed[], text: string): string | null {
  const ref = parseRef(text);
  const board = ref && keyHolder(boards, ref.key);
  return board?.key ? `${board.key.toUpperCase()}-${ref!.number}` : null;
}

/**
 * The keys to write so that every board out of the trash has one of its own: a key for
 * a board without one, a new key for a board that lost a clash. Boards in the given
 * order (the same on every computer), so two of them write the same keys.
 */
export function settledKeys(boards: Keyed[]): Map<string, string> {
  const losers = new Set(keyClashes(boards).flatMap((c) => c.boards.slice(1)));
  const taken = new Set([...boards.filter((b) => b.key && !losers.has(b.id)).map((b) => b.key!.toUpperCase()), ...boards.flatMap(formerOf)]);
  const keys = new Map<string, string>();
  for (const b of boards) {
    if (b.archivedAt || (b.key && !losers.has(b.id))) continue;
    const key = deriveKey(b.name, taken);
    taken.add(key);
    keys.set(b.id, key);
  }
  return keys;
}

/** The key typed by the user, cleaned; null when it can't be one. */
export function cleanKey(input: string): string | null {
  const key = letters(input).replace(/\s+/g, "");
  return KEY_PATTERN.test(key) ? key : null;
}

const validNumber = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/**
 * The highest number the board's cards took to the archive (TOD-124), kept in board.json
 * so it is never given again, even once archived cards are no longer read (TOD-122).
 */
export function archivedNumber(board: Pick<Board, "archivedNumber">, cards: Pick<Card, "number" | "archivedAt">[]): number {
  const kept = validNumber(board.archivedNumber) ? board.archivedNumber : 0;
  return cards.reduce((max, c) => (c.archivedAt && validNumber(c.number) && c.number > max ? c.number : max), kept);
}

/**
 * The number a board must keep once `card` has left for another board (TOD-228), when it
 * was its highest: the next card would take it, and the branch, PR and texts naming
 * « TOD-41 » would then mean another card. Null when there is nothing to keep.
 */
export function numberLeft(board: Pick<Board, "archivedNumber">, card: Pick<Card, "id" | "number">, cards: Pick<Card, "id" | "number">[]): number | null {
  const next = nextNumber(cards.filter((c) => c.id !== card.id), board.archivedNumber);
  return validNumber(card.number) && card.number >= next ? card.number : null;
}

/**
 * Number for a new card of a board: one more than the highest, archived cards included,
 * and above `floor`, the board's archivedNumber.
 */
export function nextNumber(cards: Pick<Card, "number">[], floor?: number): number {
  return cards.reduce((max, c) => (validNumber(c.number) && c.number > max ? c.number : max), validNumber(floor) ? floor : 0) + 1;
}

/**
 * Cards that need a (new) number: those without one, and the newer of two
 * cards sharing one. Oldest first, so the result is the same on every computer.
 */
export function numbering(cards: Card[], floor?: number): { card: Card; number: number }[] {
  const ordered = [...cards].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const kept = new Set<number>();
  const missing: Card[] = [];
  for (const c of ordered) {
    if (validNumber(c.number) && !kept.has(c.number)) kept.add(c.number);
    else missing.push(c);
  }
  let next = Math.max(validNumber(floor) ? floor : 0, ...kept) + 1;
  return missing.map((card) => ({ card, number: next++ }));
}

/** SOL-42, or null while the card has no number yet. */
export function refOf(board: Pick<Board, "key">, card: Pick<Card, "number">): string | null {
  return board.key && validNumber(card.number) ? `${board.key}-${card.number}` : null;
}

/** "SOL-42" (any case) → { key: "SOL", number: 42 }. */
export function parseRef(text: string): { key: string; number: number } | null {
  const m = REF_PATTERN.exec(text.trim());
  return m ? { key: m[1].toUpperCase(), number: Number(m[2]) } : null;
}

/** Ids such as SOL-42 written in a text, each once, in order of appearance. */
export function refsIn(text: string): string[] {
  return [...new Set([...text.matchAll(REFS_IN_TEXT)].map((m) => `${m[1]}-${Number(m[2])}`))];
}
