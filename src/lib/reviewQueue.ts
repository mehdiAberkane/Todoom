// « To review » in My work (TOD-324): the cards of every board that wait for the user's
// look, the one waiting longest first, and which one comes next once a verdict is given.
import type { Author, Board, Card, CardComment, HistoryEvent } from "../types";
import { mergedHistory } from "./activity";
import { lastReport } from "./handedBack";
import { staysOf } from "./timeline";
import { awaitsVerdict } from "./verdict";

export interface QueueItem {
  board: Board;
  card: Card;
  /** When it came in its column; its last change when the history doesn't say. */
  since: string;
  /** Who handed it back: the agent of its last report, else whoever moved it there. */
  by: Author | null;
}

export function reviewQueue(
  boards: Board[],
  cards: Record<string, Card[]>,
  history: Record<string, Record<string, HistoryEvent[]>>,
  comments: Record<string, CardComment[]>,
  only: (board: Board) => boolean = () => true,
): QueueItem[] {
  return boards
    .filter((b) => !b.archivedAt && only(b))
    .flatMap((board) =>
      (cards[board.id] ?? [])
        .filter((card) => awaitsVerdict(card, board))
        .map((card) => {
          const events = mergedHistory(history[card.id]);
          const stay = staysOf(card, board, events).pop();
          const moved = events.filter((e) => e.field === "column" || e.field === "board" || e.field === "created").pop();
          return { board, card, since: stay && !stay.guessed ? stay.from : card.updatedAt || card.createdAt, by: lastReport(comments[card.id] ?? [])?.author ?? moved?.by ?? null };
        }),
    )
    .sort((a, b) => a.since.localeCompare(b.since));
}

/** The queue as it was opened, seen from one of its cards: its place, and those before and after that still wait. */
export function aroundInQueue(queue: readonly string[], id: string, waits: (id: string) => boolean): { at: number; previous: string | null; next: string | null } | null {
  const at = queue.indexOf(id);
  if (at < 0) return null;
  return { at: at + 1, previous: queue.slice(0, at).reverse().find(waits) ?? null, next: queue.slice(at + 1).find(waits) ?? null };
}
