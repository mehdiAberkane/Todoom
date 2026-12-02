// Reading the archive kept apart (TOD-122) into cards the interface can show; the
// rules of the archive are in coldStorage.ts (kept free of the app's store, for the todoom command).
import type { Board, Card, FileEntry } from "../types";
import { liveOf, type ColdData } from "./coldStorage";
import { parse } from "./store";

/**
 * Reads the archive's files with the same checks as the folder's: each one taken
 * back to its place on the board, then parsed with the boards it belongs to. A
 * card that is also on the board is left out: the copy on the board wins.
 */
export function parseCold(files: FileEntry[], boards: Board[], live: Record<string, Card[]>): ColdData {
  const onBoard = new Set(Object.values(live).flatMap((cards) => cards.map((c) => c.id)));
  const moved = files.flatMap((f) => {
    const path = liveOf(f.path);
    return path ? [{ path, content: f.content }] : [];
  });
  const boardFiles = boards.map((b) => ({ path: `boards/${b.id}/board.json`, content: JSON.stringify(b) }));
  const data = parse([...boardFiles, ...moved]);
  const cards = Object.values(data.cards)
    .flat()
    .filter((c) => c.archivedAt && !onBoard.has(c.id));
  const ids = new Set(cards.map((c) => c.id));
  const only = <T>(byCard: Record<string, T>) => Object.fromEntries(Object.entries(byCard).filter(([id]) => ids.has(id)));
  return { cards, comments: only(data.comments), history: only(data.history), attachments: only(data.attachments) };
}

