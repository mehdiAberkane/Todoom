// The boards' trash: a board put there stays restorable this long, then the app
// deletes it for good. Shared by the app and the todoom command.

import type { Board } from "../types";
import { localGet, localSet } from "./utils";

/** How long a board stays in the trash before it is deleted for good. */
export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/** When a trashed board will be deleted for good. */
export const purgeDate = (board: Pick<Board, "archivedAt">) => new Date(Date.parse(board.archivedAt!) + TRASH_DAYS * DAY_MS);

/**
 * Boards whose time in the trash is over. With `seenHere` (when this computer first saw
 * each in the trash), also only those it has seen there that long: a date written in the
 * shared folder (a script, a computer with a wrong clock) can't empty the trash early (TOD-218).
 */
export function expiredBoards(boards: Board[], now = Date.now(), seenHere?: Record<string, string>): Board[] {
  return boards.filter((b) => {
    if (!b.archivedAt || !(purgeDate(b).getTime() <= now)) return false;
    if (!seenHere) return true;
    const seen = seenHere[b.id];
    return !!seen && Date.parse(seen) + TRASH_DAYS * DAY_MS <= now;
  });
}

const SEEN_KEY = "todoom-trash-seen";

/** When this computer first saw each trashed board in the trash: kept on this computer, never in Drive. */
export function noteTrashed(boards: Board[], seen: Record<string, string>, now = new Date()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of boards) if (b.archivedAt) out[b.id] = typeof seen[b.id] === "string" && !Number.isNaN(Date.parse(seen[b.id])) ? seen[b.id] : now.toISOString();
  return out;
}

export function loadTrashSeen(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localGet(SEEN_KEY) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const saveTrashSeen = (seen: Record<string, string>) => localSet(SEEN_KEY, JSON.stringify(seen));
