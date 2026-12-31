// How agents' work goes (TOD-335), read from the cards' history as it is: the cards sent back
// from review, and how long a card stays claimed.
import type { Board, Card, HistoryEvent } from "../types";
import { roleByName, takeColumn } from "./links";

const plain = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** A move from review back to work: to the column cards are taken from, or to one in progress. Not to « Backlog »: put aside. */
export function isSentBack(e: HistoryEvent, board: Board): boolean {
  if (e.field !== "column" || !e.from || !e.to || roleByName(board, e.from) !== "review") return false;
  const toTake = takeColumn(board.columns)?.name;
  return roleByName(board, e.to) === "doing" || (!!toTake && plain(e.to) === plain(toTake));
}

export interface Share {
  /** Cards that came to review in the period, or came back from it. */
  reviewed: number;
  /** Those sent back at least once. */
  returned: number;
}

export interface Claimed {
  /** Computer · agent, without the conversation. */
  by: string;
  ms: number;
}

export interface Rework extends Share {
  /** The board's labels with a reviewed card, the most sent back first. */
  byLabel: ({ label: Board["labels"][number] } & Share)[];
  /** The claims ended in the period; one still held has no length yet. */
  claims: Claimed[];
}

/** The claims of a card ended since `from` (ISO), from its history, oldest first. */
export function claimsEnded(history: readonly HistoryEvent[], from: string): Claimed[] {
  const out: Claimed[] = [];
  let held: { label: string; at: string } | null = null;
  for (const e of history) {
    if (e.field !== "claimedBy") continue;
    // A start missing from the history: how long it was held isn't known.
    if (held && e.from === held.label && e.at >= from) out.push({ by: held.label.split(" (")[0], ms: Math.max(0, Date.parse(e.at) - Date.parse(held.at)) });
    held = e.to ? { label: e.to, at: e.at } : null;
  }
  return out;
}

/** The figures of a board since `from` (ISO), archived cards included. */
export function reworkOf(board: Board, cards: Card[], historyOf: (cardId: string) => readonly HistoryEvent[], from: string): Rework {
  const seen: { card: Card; back: boolean }[] = [];
  const claims: Claimed[] = [];
  for (const card of cards) {
    const history = historyOf(card.id);
    claims.push(...claimsEnded(history, from));
    const moves = history.filter((e) => e.field === "column" && e.at >= from);
    const back = moves.some((e) => isSentBack(e, board));
    if (back || moves.some((e) => e.to && roleByName(board, e.to) === "review")) seen.push({ card, back });
  }
  const share = (list: typeof seen): Share => ({ reviewed: list.length, returned: list.filter((s) => s.back).length });
  const byLabel = board.labels.flatMap((label) => {
    const of = share(seen.filter((s) => s.card.labels.includes(label.id)));
    return of.reviewed ? [{ label, ...of }] : [];
  });
  byLabel.sort((a, b) => b.returned / b.reviewed - a.returned / a.reviewed || b.reviewed - a.reviewed);
  return { ...share(seen), byLabel, claims };
}

/** Claims by who held them, the most claims first. */
export function claimsByAuthor(claims: Claimed[]): { by: string; times: number[] }[] {
  const out = new Map<string, number[]>();
  for (const c of claims) out.set(c.by, [...(out.get(c.by) ?? []), c.ms]);
  return [...out].map(([by, times]) => ({ by, times })).sort((a, b) => b.times.length - a.times.length || a.by.localeCompare(b.by));
}

/** « 25 % »; nothing reviewed, no share. */
export const percent = ({ reviewed, returned }: Share): number | null => (reviewed ? Math.round((returned / reviewed) * 100) : null);
