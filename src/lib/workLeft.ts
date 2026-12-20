// What is left to do on each board (TOD-174): the number next to it in the board
// list, which also dims a board where everything is done.
import type { Board, Card } from "../types";
import { isClosed } from "./links";
import { isAsleep } from "./recurring";

/**
 * The cards of a board still to do: outside its « done » and « abandoned » columns (TOD-205), not archived,
 * not a routine's next card still waiting. A card whose column was deleted counts.
 */
export function workLeft(board: Board | undefined, cards: Card[], today: string): number {
  return cards.filter((c) => !c.archivedAt && !isAsleep(c, today) && !isClosed(c, board)).length;
}

/** `workLeft` for every board that has cards, by board id. */
export function workLeftByBoard(boards: Board[], cards: Record<string, Card[]>, today: string): Record<string, number> {
  const byId = new Map(boards.map((b) => [b.id, b]));
  return Object.fromEntries(Object.entries(cards).map(([id, list]) => [id, workLeft(byId.get(id), list, today)]));
}
