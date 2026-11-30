// The boards' trash: a board put there stays restorable this long, then the app
// deletes it for good. Shared by the app and the todoom command.

import type { Board } from "../types";

/** How long a board stays in the trash before it is deleted for good. */
export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/** When a trashed board will be deleted for good. */
export const purgeDate = (board: Pick<Board, "archivedAt">) => new Date(Date.parse(board.archivedAt!) + TRASH_DAYS * DAY_MS);

/** Boards whose time in the trash is over. */
export function expiredBoards(boards: Board[], now = Date.now()): Board[] {
  return boards.filter((b) => b.archivedAt && purgeDate(b).getTime() <= now);
}
