// A card being created (TOD-105): what the editor gathers before its first save,
// and how it is written then, so a card closed empty never exists.
import type { Board, Card } from "../types";
import { changedFields } from "./merge";
import { inverseOf, withLink, type Located } from "./links";
import { prioritiesOf } from "./priority";
import { nextNumber } from "./shortid";
import { LIMITS } from "./validate";

/** What a new card gets beside its own fields, written right after it. */
export interface NewCardExtras {
  /** Files to attach, kept in memory until the card is saved. */
  files: File[];
  /** A first comment. */
  comment: string;
}

/** A title no longer than a card's can be. */
export const clipTitle = (title: string) => (title.length > LIMITS.title ? `${title.slice(0, LIMITS.title - 1).trimEnd()}…` : title);

/** What was typed as a title, when it is too long for one: its start, and all of it kept in the description (TOD-181). */
export const fitTitle = (text: string) => ({ title: clipTitle(text), description: text.length > LIMITS.title ? text.slice(0, LIMITS.text) : "" });

/**
 * Nothing was put in the new card: no field edited (picking a column or a board
 * alone doesn't count), no link, no claim, no file, no comment.
 */
export function isEmptyNew(base: Card, draft: Card, extras: NewCardExtras): boolean {
  return (
    changedFields(base, { ...draft, columnId: base.columnId }).length === 0 &&
    draft.links.length === 0 &&
    !draft.claimedBy &&
    extras.files.length === 0 &&
    !extras.comment.trim()
  );
}

/**
 * The draft moved to another board: its first column (or the same one if the board has
 * it), only the labels and priority that board knows, and the number it would get there
 * (shown in the branch name offered).
 */
export function onBoard(card: Card, board: Board, number: number): Card {
  const priorities = prioritiesOf(board);
  return {
    ...card,
    boardId: board.id,
    number,
    columnId: board.columns.some((c) => c.id === card.columnId) ? card.columnId : (board.columns[0]?.id ?? card.columnId),
    labels: card.labels.filter((id) => board.labels.some((l) => l.id === id)),
    priority: card.priority && priorities.some((p) => p.id === card.priority) ? card.priority : null,
  };
}

/**
 * Where the new card lands on its board: the board's next number (archived cards
 * count, so a number is never given twice) and the bottom of its column, unless it
 * stays in the column it was opened for, at the place given then.
 */
export function placed(card: Card, boardCards: Card[], opened: { columnId: string; order: number } | null, floor?: number): Card {
  const order =
    opened && opened.columnId === card.columnId
      ? opened.order
      : boardCards.filter((c) => c.columnId === card.columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
  return { ...card, number: nextNumber(boardCards, floor), order };
}

/** The other ends of the new card's links, each with the link back to it. */
export function linkedBack(card: Card, index: Map<string, Located>): Card[] {
  return card.links.flatMap((l) => {
    const other = index.get(l.cardId)?.card;
    return other ? [withLink(other, inverseOf(l.type), card.id)] : [];
  });
}
