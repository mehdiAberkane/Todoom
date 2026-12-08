// Sweep mode (TOD-142): the app moves from one board to the next, to show them in turn.
import { isTyping } from "./keys";

/** How long a board stays on screen. */
export const SWEEP_MS = 60_000;
/** When the user is busy at that moment, the sweep looks again after this. */
export const SWEEP_RETRY_MS = 5_000;

/**
 * The board to show after the current one: the next in the list, going round, that has work left (TOD-174).
 * Null when no other board has any (the sweep would stay where it is).
 */
export function nextSweepBoard(boardIds: string[], counts: Record<string, number>, currentId: string | undefined): string | null {
  const from = currentId ? boardIds.indexOf(currentId) : -1;
  for (let step = 1; step <= boardIds.length; step++) {
    const id = boardIds[(from + step + boardIds.length) % boardIds.length];
    if (id !== currentId && (counts[id] ?? 0) > 0) return id;
  }
  return null;
}

/** The user is in the middle of something: typing, a window open, a card or a column being dragged. */
export function sweepBusy(doc: Pick<Document, "activeElement" | "querySelector"> = document): boolean {
  return isTyping(doc.activeElement) || !!doc.querySelector(".modal, .card.overlay, .column.overlay");
}
