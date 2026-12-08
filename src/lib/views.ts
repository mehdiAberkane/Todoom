// Saved views (TOD-166): a filter given a name, on one board or on all of them.
// Kept on this computer, as each board's own filter is. Labels and priority
// levels are kept by name, so a view of every board finds them on each.
import type { Board, Card } from "../types";
import { prioritiesOf } from "./priority";
import { DUE_FILTERS, matchesDue, matchesQuery, NO_FILTER, type BoardFilter, type DueFilter } from "./sorting";
import { plain } from "./notify";
import { localGet, localSet } from "./utils";

export interface SavedView {
  id: string;
  name: string;
  /** The board it filters, or null for every board. */
  boardId: string | null;
  query: string;
  /** Label names. */
  labels: string[];
  /** Priority level names. */
  priorities: string[];
  due: DueFilter;
}

const KEY = "todoom-views";
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function loadViews(): SavedView[] {
  try {
    const saved: unknown = JSON.parse(localGet(KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.flatMap((v) =>
      v && typeof v.id === "string" && typeof v.name === "string"
        ? [
            {
              id: v.id,
              name: v.name,
              boardId: typeof v.boardId === "string" ? v.boardId : null,
              query: typeof v.query === "string" ? v.query : "",
              labels: strings(v.labels),
              priorities: strings(v.priorities),
              due: DUE_FILTERS.includes(v.due) ? (v.due as DueFilter) : "",
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

export const saveViews = (views: SavedView[]) => localSet(KEY, JSON.stringify(views));

/** The view a board's filter bar makes, under `name`. */
export function viewOf(id: string, name: string, board: Board, filter: BoardFilter, everyBoard: boolean): SavedView {
  const named = (list: { id: string; name: string }[], ids: string[]) => ids.flatMap((i) => list.find((x) => x.id === i)?.name ?? []);
  return {
    id,
    name,
    boardId: everyBoard ? null : board.id,
    query: filter.query,
    labels: named(board.labels, filter.labels),
    priorities: named(prioritiesOf(board), filter.priorities),
    due: filter.due,
  };
}

/** The ids a board gives to the names of a view; null when the board lacks one it needs. */
function idsOn(board: Board, view: SavedView): BoardFilter | null {
  const find = (list: { id: string; name: string }[], name: string) => list.find((x) => plain(x.name) === plain(name))?.id;
  const labels = view.labels.map((n) => find(board.labels, n));
  const priorities = view.priorities.map((n) => find(prioritiesOf(board), n)).filter((i): i is string => !!i);
  // Every label is required; one of the priority levels is enough.
  if (labels.some((i) => !i) || (view.priorities.length > 0 && !priorities.length)) return null;
  return { ...NO_FILTER, query: view.query, labels: labels as string[], priorities, due: view.due };
}

/** The filter bar of a board opened through a view. */
export const filterFor = (board: Board, view: SavedView): BoardFilter => idsOn(board, view) ?? { ...NO_FILTER, query: view.query, due: view.due };

/** The cards of one board a view shows. */
export function viewCards(board: Board, cards: Card[], view: SavedView): Card[] {
  const filter = idsOn(board, view);
  if (!filter) return [];
  return cards.filter(
    (c) =>
      !c.archivedAt &&
      matchesQuery(board, c, filter.query) &&
      filter.labels.every((l) => c.labels.includes(l)) &&
      (!filter.priorities.length || (!!c.priority && filter.priorities.includes(c.priority))) &&
      matchesDue(c, filter.due),
  );
}
