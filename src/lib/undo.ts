// Undo: each action of the user (a drag, a card saved, archived or deleted, a
// column removed…) is kept as the cards and boards it changed, before and
// after. Undoing writes the « before » back, unless the card or board was
// changed since (on another computer, by an agent): that part is left alone.
import type { Board, Card, CardComment, HistoryEvent } from "../types";
import { nextNumber } from "./shortid";

export type UndoEntry =
  /** `before` null: the card was made; `after` null: it was deleted. */
  | { kind: "card"; id: string; before: Card | null; after: Card | null }
  | { kind: "board"; id: string; before: Board; after: Board }
  /**
   * A card moved to another board (TOD-104): its file, comments, history and
   * attachments changed folder. Undoing moves them all back, not just the card.
   */
  | { kind: "boardMove"; id: string; before: Card; after: Card; boardName: string };

/** What a deleted card had besides itself, to put it back. */
export interface Deleted {
  comments: CardComment[];
  history: Record<string, HistoryEvent[]>;
}

export interface UndoGroup {
  id: number;
  entries: UndoEntry[];
  /** For deleted cards, by card id. */
  deleted: Record<string, Deleted>;
  /** Comments written with the action (a reason, TOD-325), or by undoing it taken away: they come and go with it. */
  said?: { comment: CardComment; boardId: string; added: boolean }[];
}

/** Adds a change to a group; a thing changed twice keeps its first « before » and its last « after ». */
export function withEntry(entries: UndoEntry[], entry: UndoEntry): UndoEntry[] {
  // A card moved to another board, then edited there by the same action: still one move back.
  const move = entries.findIndex((e) => e.kind === "boardMove" && entry.kind === "card" && e.id === entry.id && !!entry.after && entry.after.boardId === e.after.boardId);
  if (move >= 0) return entries.map((e, j) => (j === move ? ({ ...e, after: entry.after } as UndoEntry) : e));
  const i = entries.findIndex((e) => e.kind === entry.kind && e.id === entry.id);
  if (i < 0) return [...entries, entry];
  const merged = { ...entries[i], after: entry.after } as UndoEntry;
  // Made then deleted in the same action: nothing to undo.
  if (merged.kind === "card" && !merged.before && !merged.after) return entries.filter((_, j) => j !== i);
  return entries.map((e, j) => (j === i ? merged : e));
}

const orderOnly = (a: Card, b: Card) => {
  const { order: _a, updatedAt: _ua, ...x } = a;
  const { order: _b, updatedAt: _ub, ...y } = b;
  return JSON.stringify(x) === JSON.stringify(y);
};

/**
 * Whether a change written by someone else than the user (a number given, an undo)
 * is the same thing as this entry: the entry's « after » then becomes it.
 */
export function holds(e: UndoEntry, change: UndoEntry): boolean {
  if (!e.after || !change.after || e.id !== change.id) return false;
  if (e.kind === change.kind) return true;
  return e.kind === "boardMove" && change.kind === "card" && change.after.boardId === e.after.boardId;
}

const stamp = (e: UndoEntry["before"] | UndoEntry["after"]) => e?.updatedAt;

/**
 * An action written outside the user's own (a number given, an undo, a redo)
 * changed a thing: the latest group holding it now ends there, so that it can
 * still be undone, or redone. Only when that write started from where the group
 * ended: one made over an agent's or another computer's change (a PR merged, a
 * routine) must not let undoing the group wipe that change (TOD-222). The group
 * then stays as it was, and undoing it is refused as stale.
 */
export function follow(groups: UndoGroup[], change: UndoEntry): void {
  if (!change.after) return;
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i].entries.some((e) => holds(e, change))) continue;
    const fromEnd = (e: UndoEntry) => !!change.before && stamp(e.after) === stamp(change.before);
    groups[i].entries = groups[i].entries.map((e) => (holds(e, change) && fromEnd(e) ? ({ ...e, after: change.after } as UndoEntry) : e));
    return;
  }
}

/** The i18n key (its count, and what it names) saying what an action did, for the « Undo » banner. */
export function describe(group: UndoGroup): { key: string; n: number; params?: Record<string, string> } {
  const moves = group.entries.filter((e): e is Extract<UndoEntry, { kind: "boardMove" }> => e.kind === "boardMove");
  if (moves.length) return { key: "undo.movedToBoard", n: moves.length, params: { board: moves[0].boardName } };
  const cards = group.entries.filter((e): e is Extract<UndoEntry, { kind: "card" }> => e.kind === "card");
  const boards = group.entries.filter((e): e is Extract<UndoEntry, { kind: "board" }> => e.kind === "board");
  if (boards.some((b) => b.after.columns.length < b.before.columns.length)) return { key: "undo.columnDeleted", n: 1 };
  if (boards.some((b) => !b.before.archivedAt && b.after.archivedAt)) return { key: "undo.boardTrashed", n: 1 };
  if (!cards.length) return { key: "undo.board", n: boards.length };
  // A drag rewrites the order of the cards around: only the others say what happened.
  const real = cards.filter((e) => !e.before || !e.after || !orderOnly(e.before, e.after));
  if (!real.length) return { key: "undo.moved", n: 1 };
  const n = real.length;
  const all = (test: (e: (typeof real)[number]) => boolean) => real.every(test);
  if (all((e) => !e.before)) return { key: "undo.created", n };
  if (all((e) => !e.after)) return { key: "undo.deleted", n };
  if (all((e) => !!e.before && !!e.after && !e.before.archivedAt && !!e.after.archivedAt)) return { key: "undo.archived", n };
  if (all((e) => !!e.before && !!e.after && !!e.before.archivedAt && !e.after.archivedAt)) return { key: "undo.restored", n };
  if (all((e) => !!e.before && !!e.after && (e.before.columnId !== e.after.columnId || e.before.boardId !== e.after.boardId))) return { key: "undo.moved", n };
  return { key: "undo.edited", n };
}

export interface UndoPlan {
  /** Saved back as they were (the current updatedAt kept, so the save is newer). */
  save: Card[];
  /** Made by the action: deleted again. */
  remove: Card[];
  /** Deleted by the action: written back, with their comments and history. */
  recreate: Card[];
  boards: Board[];
  /** Moved to another board by the action: taken back to their board (`to`), from where they are now. */
  moveBack: { now: Card; to: Card }[];
  /** The comments written with it, of the cards that go back: one that stays as it is keeps its reason. */
  said: NonNullable<UndoGroup["said"]>;
  /** Changed since the action: left as they are. */
  stale: number;
}

/**
 * A card going back to the board it came from, as it was there: its old number,
 * unless a card made there since has taken it (then the board's next one).
 */
export function returned(before: Card, now: Card, boardCards: Card[], floor?: number): Card {
  const others = boardCards.filter((c) => c.id !== before.id);
  const taken = before.number !== undefined && others.some((c) => c.number === before.number);
  return { ...before, updatedAt: now.updatedAt, ...(taken ? { number: nextNumber(others, floor) } : {}) };
}

/** What undoing a group writes, given the cards and boards as they are now. */
export function undoPlan(group: UndoGroup, cardNow: (id: string) => Card | undefined, boardNow: (id: string) => Board | undefined): UndoPlan {
  const plan: UndoPlan = { save: [], remove: [], recreate: [], boards: [], moveBack: [], said: [], stale: 0 };
  for (const e of group.entries) {
    if (e.kind === "boardMove") {
      // Back only if the card is still as the move left it, and its old board is still there.
      const now = cardNow(e.id);
      const home = boardNow(e.before.boardId);
      if (now && now.updatedAt === e.after.updatedAt && now.boardId === e.after.boardId && home && !home.archivedAt) plan.moveBack.push({ now, to: e.before });
      else plan.stale++;
      continue;
    }
    if (e.kind === "board") {
      const now = boardNow(e.id);
      if (now && now.updatedAt === e.after.updatedAt) plan.boards.push({ ...e.before, updatedAt: now.updatedAt });
      else plan.stale++;
      continue;
    }
    const now = cardNow(e.id);
    if (!e.after) {
      if (now) plan.stale++;
      else plan.recreate.push(e.before!);
    } else if (!now || now.updatedAt !== e.after.updatedAt) plan.stale++;
    else if (!e.before) plan.remove.push(now);
    else plan.save.push({ ...e.before, updatedAt: now.updatedAt });
  }
  const back = new Set(plan.save.map((c) => c.id));
  plan.said = (group.said ?? []).filter((s) => back.has(s.comment.cardId));
  return plan;
}
