import type { Card, Column } from "../types";
import { isClosedColumn } from "./links";

/** Cards of a finished column shown at first, and added at each « show more » (TOD-250). */
export const CLOSED_PAGE = 50;

/**
 * The cards of a column to draw: all of them, but the first `shown` of a finished one
 * (by default its latest changed), which only grows. The one being dragged always is.
 */
export function shownCards(column: Pick<Column, "name" | "role">, cards: Card[], shown: number, dragged?: string): Card[] {
  if (cards.length <= shown || !isClosedColumn(column)) return cards;
  return cards.filter((c, i) => i < shown || c.id === dragged);
}
