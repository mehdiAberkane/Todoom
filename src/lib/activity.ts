// Comments and history of a card, kept out of its description.
//
// A comment is a file of its own: boards/<board>/comments/<card>/<id>.json.
// History is one file per card and per writer, boards/<board>/history/<card>/<writer>.json,
// where the writer is a computer's name (the app), "<name>-cli" (the todoom
// command) or "<name>-agent". Each file has a single writer, so two computers
// never write the same file and Drive has no conflict to settle.

import type { Author, Board, Card, CardComment, HistoryEvent } from "../types";
import { priorityOf } from "./priority";
import { claimLabel } from "./claim";

/** File-safe name of a writer of history files. */
export const writerName = (host: string, suffix?: string) =>
  (host.replace(/[^\w-]/g, "_") || "unknown") + (suffix ? `-${suffix}` : "");

export const commentsDir = (boardId: string, cardId: string) => `boards/${boardId}/comments/${cardId}`;
export const historyDir = (boardId: string, cardId: string) => `boards/${boardId}/history/${cardId}`;
export const commentPath = (c: Pick<CardComment, "id" | "cardId">, boardId: string) => `${commentsDir(boardId, c.cardId)}/${c.id}.json`;
export const historyPath = (boardId: string, cardId: string, writer: string) => `${historyDir(boardId, cardId)}/${writer}.json`;

/**
 * Events kept in one writer's history file of a card (TOD-92): the latest ones,
 * plus always the card's creation. Real files hold a few dozen (2.7 KB at most in
 * November 2026); a card edited thousands of times would otherwise grow its file
 * up to the 5 MB limit, past which it is refused. The command and the agent keep
 * the same number.
 */
export const MAX_HISTORY_EVENTS = 1000;

/** A writer's history events once capped: the latest MAX_HISTORY_EVENTS, the creation kept first. */
export function capped(events: HistoryEvent[], max = MAX_HISTORY_EVENTS): HistoryEvent[] {
  if (events.length <= max) return events;
  const created = events.find((e) => e.field === "created");
  const latest = events.slice(-(created ? max - 1 : max));
  return created && !latest.includes(created) ? [created, ...latest] : latest;
}

export type Change = Pick<HistoryEvent, "field" | "from" | "to">;

const columnName = (board: Board, id: string) => board.columns.find((c) => c.id === id)?.name ?? null;
const labelNames = (board: Board, ids: string[]) =>
  ids.map((id) => board.labels.find((l) => l.id === id)?.name).filter(Boolean).join(", ") || null;

/**
 * What changed between two versions of a card, worth a line in its history.
 * Values are kept as names at the time of the change, so the history stays
 * readable after a column or a label is renamed or deleted. Position, number,
 * links and checklist ticks are left out.
 */
export function changesBetween(prev: Card | undefined, next: Card, board: Board): Change[] {
  if (!prev) return [{ field: "created", to: columnName(board, next.columnId) }];
  const out: Change[] = [];
  if (prev.columnId !== next.columnId) out.push({ field: "column", from: columnName(board, prev.columnId), to: columnName(board, next.columnId) });
  if (prev.title !== next.title) out.push({ field: "title", from: prev.title, to: next.title });
  if (prev.priority !== next.priority)
    out.push({ field: "priority", from: priorityOf(board, prev)?.name ?? null, to: priorityOf(board, next)?.name ?? null });
  if ([...prev.labels].sort().join() !== [...next.labels].sort().join())
    out.push({ field: "labels", from: labelNames(board, prev.labels), to: labelNames(board, next.labels) });
  if (prev.due !== next.due) out.push({ field: "due", from: prev.due, to: next.due });
  if (prev.description !== next.description) out.push({ field: "description" });
  if (!prev.archivedAt !== !next.archivedAt) out.push({ field: "archived", to: next.archivedAt ? "archived" : null });
  if ((prev.branch ?? null) !== (next.branch ?? null)) out.push({ field: "branch", from: prev.branch ?? null, to: next.branch ?? null });
  const mr = (c: Card) => (c.mergeRequest ? `${c.mergeRequest.state} ${c.mergeRequest.url}` : null);
  if (mr(prev) !== mr(next)) out.push({ field: "mergeRequest", from: mr(prev), to: mr(next) });
  const who = (c: Card) => (c.claimedBy ? claimLabel(c.claimedBy) : null);
  if (who(prev) !== who(next)) out.push({ field: "claimedBy", from: who(prev), to: who(next) });
  return out;
}

export const eventsFor = (changes: Change[], by: Author, at = new Date().toISOString()): HistoryEvent[] =>
  changes.map((c) => ({ at, by, ...c }));

/** All the history of a card, from every writer, oldest first. */
// Kept while a card's history is the same object: the store replaces it when it changes.
const merged = new WeakMap<Record<string, HistoryEvent[]>, readonly HistoryEvent[]>();
const NONE: readonly HistoryEvent[] = Object.freeze([]);

/** The history of a card from all its writers, oldest first; the same array while the history doesn't change. */
export function mergedHistory(byWriter: Record<string, HistoryEvent[]> | undefined): readonly HistoryEvent[] {
  if (!byWriter) return NONE;
  let out = merged.get(byWriter);
  if (!out) {
    out = Object.freeze(
      Object.values(byWriter)
        .flat()
        .sort((a, b) => a.at.localeCompare(b.at)),
    );
    merged.set(byWriter, out);
  }
  return out;
}

/** Who wrote something, for display: "PC-Main", "PC-Main · Claude". */
export const authorLabel = (a: Author) => [a.host, a.agent].filter(Boolean).join(" · ");
