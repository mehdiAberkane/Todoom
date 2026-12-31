// Saved views (TOD-166): a filter given a name, on one board or on all of them.
// Kept in the shared settings (savedViews, TOD-329), so every computer has them;
// those made before it, on one computer, are taken over at its next start. Labels and
// priority levels are kept by name, so a view of every board finds them on each.
import type { Board, Card, CardComment, SavedView } from "../types";
import { COLUMN_ROLES, columnRole, inGroup, isClosed } from "./links";
import { matchesWords } from "./search";
import { isId, LIMITS } from "./validate";
import { prioritiesOf } from "./priority";
import { DUE_FILTERS, matchesDue, NO_FILTER, type BoardFilter, type DueFilter } from "./sorting";
import { plain } from "./notify";
import { localGet, localSet } from "./utils";

export type { SavedView };

const KEY = "todoom-views";
/** Where this computer's own views are put aside once taken over, in case the shared settings lost them. */
const MOVED_KEY = "todoom-views-moved";
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The views written in the settings, by this version or another: what it doesn't know is left out. */
export function viewsFrom(raw: unknown): SavedView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v): SavedView[] => {
    if (!v || !isId(v.id) || typeof v.name !== "string") return [];
    const roles = COLUMN_ROLES.filter((r) => strings(v.roles).includes(r));
    return [
      {
        id: v.id,
        name: v.name,
        boardId: typeof v.boardId === "string" ? v.boardId : null,
        query: typeof v.query === "string" ? v.query : "",
        labels: strings(v.labels),
        priorities: strings(v.priorities),
        due: DUE_FILTERS.includes(v.due) ? (v.due as DueFilter) : "",
        ...(v.closed === true ? { closed: true } : {}),
        ...(roles.length ? { roles } : {}),
        ...(v.claim === "taken" || v.claim === "free" ? { claim: v.claim } : {}),
        ...(isId(v.parent) ? { parent: v.parent } : {}),
        ...(isId(v.category) ? { category: v.category } : {}),
        ...(v.page === true ? { page: true } : {}),
      },
    ];
  });
}

/** The views this computer kept for itself before TOD-329. */
export function localViews(): SavedView[] {
  try {
    return viewsFrom(JSON.parse(localGet(KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** This computer's views are in the shared settings: no longer read from here. */
export function forgetLocalViews() {
  const own = localGet(KEY);
  if (own === null || own === "[]") return;
  localSet(MOVED_KEY, own);
  localSet(KEY, "[]");
}

/** The view a board's filter bar makes, under `name`. */
export function viewOf(id: string, name: string, board: Board, filter: BoardFilter, everyBoard: boolean): SavedView {
  const named = (list: { id: string; name: string }[], ids: string[]) => ids.flatMap((i) => list.find((x) => x.id === i)?.name ?? []);
  return {
    id,
    name,
    boardId: everyBoard ? null : board.id,
    query: filter.query.slice(0, LIMITS.itemText),
    labels: named(board.labels, filter.labels),
    priorities: named(prioritiesOf(board), filter.priorities),
    due: filter.due,
    ...(filter.parent ? { parent: filter.parent } : {}),
  };
}

/** The ids a board gives to the names of a view; null when the board lacks one it needs. */
export function idsOn(board: Board, view: SavedView): BoardFilter | null {
  const find = (list: { id: string; name: string }[], name: string) => list.find((x) => plain(x.name) === plain(name))?.id;
  const labels = view.labels.map((n) => find(board.labels, n));
  const priorities = view.priorities.map((n) => find(prioritiesOf(board), n)).filter((i): i is string => !!i);
  // Every label is required; one of the priority levels is enough.
  if (labels.some((i) => !i) || (view.priorities.length > 0 && !priorities.length)) return null;
  return { ...NO_FILTER, query: view.query, labels: labels as string[], priorities, due: view.due, ...(view.parent ? { parent: view.parent } : {}) };
}

/** The filter bar of a board opened through a view. */
export const filterFor = (board: Board, view: SavedView): BoardFilter => idsOn(board, view) ?? { ...NO_FILTER, query: view.query, due: view.due };

/**
 * A board's filter bar can't say it all: a view that asks for more has its own page, even
 * on one board. So does one made from a search (TOD-334), whose words may be anywhere in a card.
 */
export const needsPage = (view: SavedView) => !!view.roles?.length || !!view.claim || !!view.page;

/**
 * The cards of one board a view shows: the work left only, unless it asks for the finished
 * ones too (TOD-329) or names their column's role. Archived cards never are.
 */
export function viewCards(board: Board, cards: Card[], view: SavedView, comments: Record<string, CardComment[]> = {}): Card[] {
  const filter = idsOn(board, view);
  if (!filter) return [];
  const roles = view.roles ?? [];
  const columns = new Set(board.columns.filter((c) => roles.includes(columnRole(c))).map((c) => c.id));
  return cards.filter(
    (c) =>
      !c.archivedAt &&
      (roles.length ? columns.has(c.columnId) : view.closed || !isClosed(c, board)) &&
      (!view.claim || !!c.claimedBy === (view.claim === "taken")) &&
      (!view.parent || inGroup(c, view.parent)) &&
      matchesWords(view.query, board, c, comments[c.id]) &&
      filter.labels.every((l) => c.labels.includes(l)) &&
      (!filter.priorities.length || (!!c.priority && filter.priorities.includes(c.priority))) &&
      matchesDue(c, filter.due),
  );
}

export interface ViewRow {
  board: Board;
  card: Card;
}

/** A view's cards of every board it covers, the most urgent first: by priority level, then due date, then last change. */
export function viewRows(view: SavedView, boards: Board[], cards: Record<string, Card[]>, comments: Record<string, CardComment[]> = {}): ViewRow[] {
  const rank = ({ board, card }: ViewRow) => {
    const at = prioritiesOf(board).findIndex((p) => p.id === card.priority);
    return at < 0 ? Infinity : at;
  };
  return boards
    .filter((b) => !b.archivedAt && (view.boardId ? b.id === view.boardId : !view.category || b.category === view.category))
    .flatMap((board) => viewCards(board, cards[board.id] ?? [], view, comments).map((card) => ({ board, card, rank: rank({ board, card }) })))
    .sort((a, b) => (a.rank === b.rank ? 0 : a.rank - b.rank) || (a.card.due ?? "9999").localeCompare(b.card.due ?? "9999") || b.card.updatedAt.localeCompare(a.card.updatedAt))
    .map(({ board, card }) => ({ board, card }));
}
