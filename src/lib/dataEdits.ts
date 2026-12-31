// Changes of what is in memory, as the store shows them before the disk has them.
import type { Board, Card, CardComment } from "../types";

interface Comments {
  comments: Record<string, CardComment[]>;
}

/** With the comment, or its new text. */
export function withComment<T extends Comments>(d: T, comment: CardComment): T {
  const others = (d.comments[comment.cardId] ?? []).filter((c) => c.id !== comment.id);
  return { ...d, comments: { ...d.comments, [comment.cardId]: [...others, comment] } };
}

export function withoutComment<T extends Comments>(d: T, comment: CardComment): T {
  return { ...d, comments: { ...d.comments, [comment.cardId]: (d.comments[comment.cardId] ?? []).filter((c) => c.id !== comment.id) } };
}

/** With a board as it is now, in its place. */
export function withBoard<T extends { boards: Board[] }>(d: T, board: Board): T {
  return { ...d, boards: d.boards.map((b) => (b.id === board.id ? board : b)) };
}

/** The card gone from the board `from`, and on the one it now names. */
export function withMoved<T extends { cards: Record<string, Card[]> }>(d: T, moved: Card, from: string): T {
  const without = (boardId: string) => (d.cards[boardId] ?? []).filter((c) => c.id !== moved.id);
  return { ...d, cards: { ...d.cards, [from]: without(from), [moved.boardId]: [...without(moved.boardId), moved] } };
}
