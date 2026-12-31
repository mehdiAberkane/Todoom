// The user's verdict on work handed back (TOD-323): done, or to do again with a reason.
import type { Board, Card } from "../types";
import { columnKind } from "./categoryView";
import { isDoneColumn, takeColumn } from "./links";

/** Waiting for the user's look: in a review column, or in « Echec ». */
export function awaitsVerdict(card: Card, board: Board): boolean {
  const column = board.columns.find((c) => c.id === card.columnId);
  const kind = column && columnKind(column);
  return !card.archivedAt && (kind === "review" || kind === "failed");
}

const others = (card: Card, cards: Card[], columnId: string) => cards.filter((c) => c.columnId === columnId && c.id !== card.id && !c.archivedAt).map((c) => c.order);

/** The card finished, at the bottom of the board's « done » column, nobody on it any more; null without such a column. */
export function accepted(card: Card, board: Board, cards: Card[]): Card | null {
  const column = board.columns.find(isDoneColumn);
  return column ? { ...card, columnId: column.id, order: Math.max(-1, ...others(card, cards, column.id)) + 1, claimedBy: null } : null;
}

/** The card given back to whoever takes the next one: the first to take, and free. Null without a column to take from. */
export function sentBack(card: Card, board: Board, cards: Card[]): Card | null {
  const column = takeColumn(board.columns);
  return column ? { ...card, columnId: column.id, order: Math.min(1, ...others(card, cards, column.id)) - 1, claimedBy: null } : null;
}
