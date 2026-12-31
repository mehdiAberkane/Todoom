// Automatic archiving: a column can archive the cards that stayed in it a
// number of days (« Terminé » after 14 days, say). The app does it when it
// reads the folder; archived cards can still be restored from the Archives.
import type { Board, Card, Column, HistoryEvent } from "../types";
import { isDoneColumn } from "./links";
import { staysOf } from "./timeline";

/**
 * The delay a new board's « done » column archives its cards after (TOD-246): finished
 * cards that stay on the board are read, sent to the page and copied in every snapshot.
 */
export const DONE_ARCHIVE_DAYS = 30;

/** A board's « done » column that keeps many cards and archives none: worth offering to archive them. */
export interface HeavyDone {
  board: Board;
  column: Column;
  count: number;
}

/** The boards whose « done » column keeps at least `min` cards and never archives them, the fullest first. */
export function heavyDoneColumns(boards: Board[], cardsOf: (boardId: string) => readonly Card[], min = 100): HeavyDone[] {
  return boards
    .flatMap((board) => {
      const cards = cardsOf(board.id);
      return board.columns
        .filter((column) => isDoneColumn(column) && !(column.archiveAfter && column.archiveAfter > 0))
        .map((column) => ({ board, column, count: cards.filter((c) => c.columnId === column.id && !c.archivedAt).length }));
    })
    .filter((h) => h.count >= min)
    .sort((a, b) => b.count - a.count);
}

/** The boards of these columns with the archiving set on each of them, once per board (TOD-316). */
export function archivingHeavy(heavy: HeavyDone[], days = DONE_ARCHIVE_DAYS): Board[] {
  const boards = new Map(heavy.map(({ board }) => [board.id, board]));
  for (const { board, column } of heavy) {
    const at = boards.get(board.id)!;
    boards.set(board.id, { ...at, columns: at.columns.map((c) => (c.id === column.id ? { ...c, archiveAfter: days } : c)) });
  }
  return [...boards.values()];
}

const DAY_MS = 86_400_000;

/**
 * When the card entered the column it is in, from its history. Without a
 * history that says so, its last change: later than the truth, so a card is
 * archived late rather than early.
 */
export function enteredAt(card: Card, board: Board, history: readonly HistoryEvent[]): string {
  const stays = staysOf(card, board, history);
  const stay = stays[stays.length - 1];
  const entered = stay && !stay.guessed ? stay.from : card.updatedAt || card.createdAt;
  // A card restored from the archives starts over: it isn't archived again at once.
  const restored = history.filter((e) => e.field === "archived" && !e.to).map((e) => e.at);
  return [entered, ...restored].reduce((a, b) => (b > a ? b : a));
}

/**
 * The cards to archive now: past their column's delay. Not the ones someone
 * is working on, nor a routine waiting for its next card (see recurring.ts).
 */
export function dueForArchive(board: Board, cards: Card[], historyOf: (cardId: string) => readonly HistoryEvent[], now = Date.now()): Card[] {
  const delays = new Map(board.columns.filter((c) => c.archiveAfter && c.archiveAfter > 0).map((c) => [c.id, c.archiveAfter! * DAY_MS]));
  if (!delays.size) return [];
  return cards.filter((card) => {
    const delay = delays.get(card.columnId);
    if (delay === undefined || card.archivedAt || card.claimedBy || card.repeat) return false;
    return now - Date.parse(enteredAt(card, board, historyOf(card.id))) >= delay;
  });
}
