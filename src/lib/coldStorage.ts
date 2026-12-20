// The archive kept apart (TOD-122). A card archived more than COLD_AFTER_DAYS ago
// leaves the folder read at every change: with its comments, history and
// attachments it goes to boards/<board>/archive/<card>/ (card.json, comments/,
// history/, attachments/), read only when asked: the « Archives » window, a
// search, a restore. Until then an archived card stays where it was, so the
// pages that look back (activity, the week's summary) still count it.
import type { Attachment, Board, Card, CardComment, HistoryEvent } from "../types";

// 14 days (TOD-246), down from 30: an archived card stayed read, sent to the page and snapshotted a month
// more, while it can still be restored from the archive apart, with everything that follows it.
export const COLD_AFTER_DAYS = 14;
const DAY_MS = 86_400_000;

const FOLLOWERS = ["comments", "history", "attachments"] as const;

export const archiveDir = (boardId: string, cardId: string) => `boards/${boardId}/archive/${cardId}`;

/** Where a file of the archive lives once back on the board: boards/b/archive/c/card.json → boards/b/cards/c.json. */
export function liveOf(path: string): string | null {
  const p = path.split("/");
  if (p[0] !== "boards" || p[2] !== "archive" || p.length < 5) return null;
  const [, board, , card, kind, file] = p;
  if (p.length === 5 && kind === "card.json") return `boards/${board}/cards/${card}.json`;
  if (p.length === 6 && (FOLLOWERS as readonly string[]).includes(kind)) return `boards/${board}/${kind}/${card}/${file}`;
  return null;
}

/** Where a file of a card goes in the archive: the inverse of liveOf. */
export function coldOf(path: string): string | null {
  const p = path.split("/");
  if (p[0] !== "boards") return null;
  if (p.length === 4 && p[2] === "cards" && p[3].endsWith(".json")) return `${archiveDir(p[1], p[3].slice(0, -5))}/card.json`;
  if (p.length === 5 && (FOLLOWERS as readonly string[]).includes(p[2])) return `${archiveDir(p[1], p[3])}/${p[2]}/${p[4]}`;
  return null;
}

/** Whether a path of the data folder lies in a board's archive. */
export const isCold = (path: string) => /^boards\/[^/]+\/archive\//.test(path);

/** Whether a file belongs to card `cardId` of board `boardId`, on the board: the card, or what follows it. */
export function followsCard(path: string, boardId: string, cardId: string): boolean {
  if (path === `boards/${boardId}/cards/${cardId}.json`) return true;
  return FOLLOWERS.some((kind) => path.startsWith(`boards/${boardId}/${kind}/${cardId}/`));
}

/**
 * The archived cards of a board to put away now: archived over COLD_AFTER_DAYS
 * ago, and with a number already kept in board.json (TOD-124), so that it is
 * never given again once the card is no longer read.
 */
export function dueForColdStorage(board: Board, cards: Card[], now = Date.now()): Card[] {
  const kept = board.archivedNumber ?? 0;
  return cards.filter((c) => {
    if (c.boardId !== board.id || !c.archivedAt) return false;
    const at = Date.parse(c.archivedAt);
    return Number.isFinite(at) && now - at > COLD_AFTER_DAYS * DAY_MS && (c.number === undefined || c.number <= kept);
  });
}

/** The archive as read: its cards (archived ones only), with their comments, history and attachments. */
export interface ColdData {
  cards: Card[];
  comments: Record<string, CardComment[]>;
  history: Record<string, Record<string, HistoryEvent[]>>;
  attachments: Record<string, Attachment[]>;
}

export const EMPTY_COLD: ColdData = { cards: [], comments: {}, history: {}, attachments: {} };

/**
 * Moves a card's files in a plain map of paths, as the desktop app moves them on
 * disk (archive.rs): the browser backend and the tests use it. Coming back, a
 * card already on the board wins over its archived copy.
 */
export function moveInMap(files: Record<string, string>, boardId: string, cardId: string, back: boolean): void {
  const dir = archiveDir(boardId, cardId);
  if (back) {
    for (const path of Object.keys(files).filter((p) => p.startsWith(dir + "/"))) {
      const to = liveOf(path);
      if (to && !(to.endsWith(".json") && to.includes("/cards/") && to in files)) files[to] = files[path];
      delete files[path];
    }
    return;
  }
  for (const path of Object.keys(files).filter((p) => followsCard(p, boardId, cardId))) {
    const to = coldOf(path);
    if (!to) continue;
    files[to] = files[path];
    delete files[path];
  }
}

/**
 * A card moved to another board in a map of paths (the browser backend), as the desktop
 * does it (TOD-223): with `content`, the card is written in `to` unless the one of `from`
 * isn't at `expected` (then given back); its comments, history and attachments follow;
 * the old card goes. Without `content`: only the followers (the attachment bytes).
 */
export function moveToBoardInMap(map: Record<string, string>, from: string, to: string, cardId: string, content?: string, expected?: string): string | null {
  const src = `boards/${from}/cards/${cardId}.json`;
  if (content !== undefined) {
    const current = map[src];
    if (current !== undefined) {
      const stamp = (JSON.parse(current) as { updatedAt?: unknown } | null)?.updatedAt;
      if ((typeof stamp === "string" ? stamp : "") !== expected) return current;
      map[`boards/${to}/cards/${cardId}.json`] = content;
    } else if (map[`boards/${to}/cards/${cardId}.json`] === undefined) throw new Error(`Carte ${cardId} introuvable`);
  }
  for (const kind of FOLLOWERS) {
    const prefix = `boards/${from}/${kind}/${cardId}/`;
    for (const path of Object.keys(map)) {
      if (!path.startsWith(prefix)) continue;
      map[`boards/${to}/${kind}/${cardId}/${path.slice(prefix.length)}`] = map[path];
      delete map[path];
    }
  }
  if (content !== undefined) delete map[src];
  return null;
}
