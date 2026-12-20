// The page of a category of boards (TOD-203): not every card, but where each board
// stands, and the cards that ask for a look.

import type { Board, Card } from "../types";
import { isDoneName, isFinished, isReviewName, openBlockers, type Located } from "./links";
import { isAsleep } from "./recurring";
import { validDue } from "./utils";
import { workLeft } from "./workLeft";

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const DOING = ["en cours", "in progress", "doing"];
const FAILED = ["echec", "failed", "failure"];

/** What a column's name says of its cards (case and accents ignored); any other name is work to do. */
export type ColumnKind = "todo" | "doing" | "review" | "failed" | "done";

export function columnKind(name: string): ColumnKind {
  if (isDoneName(name)) return "done";
  if (isReviewName(name)) return "review";
  const p = plain(name);
  if (DOING.includes(p)) return "doing";
  return FAILED.includes(p) ? "failed" : "todo";
}

export interface BoardOverview {
  board: Board;
  /** Its columns in board order, with the cards on them (archived ones and routines still waiting aside). */
  columns: { id: string; name: string; kind: ColumnKind; count: number }[];
  /** The cards not finished: the number next to the board in the sidebar. */
  left: number;
  /** The latest change of one of its cards, else of the board. */
  lastChange: string | null;
}

export function boardOverview(board: Board, cards: Card[], today: string): BoardOverview {
  const shown = cards.filter((c) => !c.archivedAt && !isAsleep(c, today));
  const latest = [board.updatedAt, ...cards.map((c) => c.updatedAt)].filter(Boolean).sort().pop() ?? null;
  return {
    board,
    columns: board.columns.map((c) => ({ id: c.id, name: c.name, kind: columnKind(c.name), count: shown.filter((card) => card.columnId === c.id).length })),
    left: workLeft(board, cards, today),
    lastChange: latest,
  };
}

/** Why a card asks for a look, most pressing first. */
export const REASONS = ["review", "failed", "overdue", "blocked", "doing"] as const;
export type AttentionReason = (typeof REASONS)[number];

export interface AttentionItem {
  board: Board;
  card: Card;
  reason: AttentionReason;
}

/**
 * The cards of these boards that ask for a look, each once, for its most pressing reason:
 * waiting for review, failed, late, blocked by an unfinished card, in progress. Latest change
 * first for each reason.
 */
export function attention(boards: Board[], cards: Record<string, Card[]>, index: Map<string, Located>, today: string): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const board of boards) {
    const kinds = new Map(board.columns.map((c) => [c.id, columnKind(c.name)]));
    for (const card of cards[board.id] ?? []) {
      if (card.archivedAt || isAsleep(card, today) || isFinished(card, board)) continue;
      const kind = kinds.get(card.columnId);
      const due = validDue(card.due);
      const reason: AttentionReason | null =
        kind === "review" ? "review"
        : kind === "failed" ? "failed"
        : due && due < today ? "overdue"
        : openBlockers(card, index).length ? "blocked"
        : kind === "doing" ? "doing"
        : null;
      if (reason) items.push({ board, card, reason });
    }
  }
  return items.sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || (b.card.updatedAt ?? "").localeCompare(a.card.updatedAt ?? ""));
}
