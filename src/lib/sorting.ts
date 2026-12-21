// Sorting a column, filtering by due date, and the filter each board remembers.

import type { Board, Card, Column } from "../types";
import { isClosedColumn, isDoneColumn, isReviewColumn, isReviewName, reviewUnblocks } from "./links";
import { prioritiesOf } from "./priority";
import { parseRef } from "./shortid";
import { isId } from "./validate";
import { addDays, localGet, localSet, toISODate } from "./utils";

export type SortKey = "priority" | "due" | "created" | "updated";
export const SORT_KEYS: SortKey[] = ["priority", "due", "created", "updated"];

/** How a column orders its cards: by hand, or kept sorted. */
export type ColumnSort = "manual" | SortKey;
export const COLUMN_SORTS: ColumnSort[] = ["manual", ...SORT_KEYS];

// « A verifier » and its other names live in links.ts (blocking needs them too).
export { isReviewName };

/**
 * The sort of a column: its own choice, else by hand (TOD-145): the cards stay
 * where the user put them, and agents take the top one first; priorities only
 * group and colour them. « Terminé » alone keeps the latest change first.
 */
export function columnSort(column: Pick<Column, "name" | "sort" | "role">): ColumnSort {
  if (column.sort && (COLUMN_SORTS as string[]).includes(column.sort)) return column.sort as ColumnSort;
  if (isDoneColumn(column)) return "updated";
  return "manual";
}

type Sortable = Pick<Card, "id" | "priority" | "due" | "createdAt" | "updatedAt" | "order"> & Waiting;
/** What says whether a card waits on another one of its column. */
type Waiting = { id: string } & Partial<Pick<Card, "links" | "archivedAt" | "wakeOn">>;
type Ordering = Pick<Board, "priorities" | "dependencyDoneAt">;

/** By hand-given position; the same position is settled by id, so every computer and agent agrees. */
export const byOrder = (a: Pick<Card, "id" | "order">, b: Pick<Card, "id" | "order">) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * How two cards of a column compare under its sort, their order aside (0: a tie,
 * which their order settles, and which a drag inside the column may change).
 * When kept sorted, a late card comes first, except in a « done » column.
 */
export function columnCompare(column: Pick<Column, "name" | "sort">, board: Pick<Board, "priorities">, today = toISODate(new Date())): (a: Sortable, b: Sortable) => number {
  const sort = columnSort(column);
  if (sort === "manual") return () => 0;
  const levels = prioritiesOf(board);
  const rank = (c: Sortable) => {
    const i = levels.findIndex((p) => p.id === c.priority);
    return i < 0 ? levels.length : i;
  };
  const byDue = (a: Sortable, b: Sortable) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
  const late = (c: Sortable) => (c.due && c.due < today ? 0 : 1);
  const lateFirst = isClosedColumn(column) ? () => 0 : (a: Sortable, b: Sortable) => late(a) - late(b);
  const key: Record<SortKey, (a: Sortable, b: Sortable) => number> = {
    priority: (a, b) => rank(a) - rank(b) || byDue(a, b),
    due: (a, b) => byDue(a, b) || rank(a) - rank(b),
    created: (a, b) => a.createdAt.localeCompare(b.createdAt),
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  };
  return (a, b) => lateFirst(a, b) || key[sort](a, b);
}

/** A column's cards by its sort then their order, dependencies aside. */
function bySort<T extends Sortable>(cards: T[], column: Pick<Column, "name" | "sort">, board: Pick<Board, "priorities">, today?: string): T[] {
  const compare = columnCompare(column, board, today);
  return [...cards].sort((a, b) => compare(a, b) || byOrder(a, b));
}

/**
 * The cards each card of a column waits on, among those of that column (TOD-172):
 * none in a column where cards no longer block (« Terminé », or « A verifier » on
 * a board set so). Links going round in a circle are ignored.
 */
function waitsInColumn(cards: Waiting[], column: Pick<Column, "name" | "role">, board: Pick<Board, "dependencyDoneAt">, today = toISODate(new Date())): Map<string, string[]> {
  const deps = new Map<string, string[]>();
  if (isClosedColumn(column) || (reviewUnblocks(board as Board) && isReviewColumn(column))) return deps;
  // An archived card blocks nothing; a routine's next card is not on the board yet.
  const here = cards.filter((c) => !c.archivedAt && !(c.wakeOn && c.wakeOn > today));
  const ids = new Set(here.map((c) => c.id));
  for (const c of here) {
    const on = (c.links ?? []).filter((l) => l.type === "dependsOn" && l.cardId !== c.id && ids.has(l.cardId)).map((l) => l.cardId);
    if (on.length) deps.set(c.id, on);
  }
  const reaches = (from: string, to: string) => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(deps.get(id) ?? []));
    }
    return false;
  };
  return new Map([...deps].map(([id, on]) => [id, on.filter((other) => !reaches(other, id))]));
}

/**
 * The sorted cards with each one that waits on another moved just below it; the
 * card waited on does not move. `held` names the cards that were moved down.
 */
function belowWaitedOn<T extends Waiting>(sorted: T[], deps: Map<string, string[]>): { cards: T[]; held: Set<string> } {
  const held = new Set<string>();
  if (!deps.size) return { cards: sorted, held };
  const cards: T[] = [];
  const placed = new Set<string>();
  const waiting: T[] = [];
  const ready = (c: T) => (deps.get(c.id) ?? []).every((id) => placed.has(id));
  const place = (card: T) => {
    cards.push(card);
    placed.add(card.id);
    for (const next of [...waiting]) {
      if (placed.has(next.id) || !ready(next)) continue;
      waiting.splice(waiting.indexOf(next), 1);
      held.add(next.id);
      place(next);
    }
  };
  for (const card of sorted) {
    if (ready(card)) place(card);
    else waiting.push(card);
  }
  return { cards, held };
}

/**
 * A column's cards in the order it shows them (and agents take them): its sort,
 * then their order, and a card never above one it waits on (TOD-172). This is
 * how they are shown: no `order` is rewritten for it.
 */
export function orderColumn<T extends Sortable>(cards: T[], column: Pick<Column, "name" | "sort">, board: Ordering, today?: string): T[] {
  return belowWaitedOn(bySort(cards, column, board, today), waitsInColumn(cards, column, board, today)).cards;
}

/**
 * Where cards dropped in a column are to be written. `cards` are all the column's
 * cards, the moved ones included; `wanted` their ids as dropped on screen. A card
 * dropped above one it waits on goes just below it, and `waits` says so. `ids`
 * is the column by sort and order (dependencies aside) with the moved cards
 * placed: what their new `order` is worked out from.
 */
export function dropPlan<T extends Sortable>(cards: T[], wanted: string[], moved: string[], column: Pick<Column, "name" | "sort">, board: Ordering, today?: string) {
  const deps = waitsInColumn(cards, column, board, today);
  let list = wanted;
  let waits: { card: string; on: string } | null = null;
  for (const id of moved) {
    const below = (deps.get(id) ?? []).filter((on) => list.indexOf(on) > list.indexOf(id));
    if (!below.length) continue;
    const on = below.reduce((a, b) => (list.indexOf(b) > list.indexOf(a) ? b : a));
    waits ??= { card: id, on };
    if (moved.length === 1) {
      list = list.filter((x) => x !== id);
      list.splice(list.indexOf(on) + 1, 0, id);
    }
  }
  const others = bySort(cards.filter((c) => !moved.includes(c.id)), column, board, today);
  const { held } = belowWaitedOn(bySort(cards, column, board, today), deps);
  // After the nearest card above that is where its own order puts it.
  const first = Math.min(...moved.map((id) => list.indexOf(id)).filter((i) => i >= 0));
  const above = list.slice(0, Math.max(0, first)).reverse().find((id) => !moved.includes(id) && !held.has(id));
  const at = above === undefined ? 0 : others.findIndex((c) => c.id === above) + 1;
  const ids = others.map((c) => c.id);
  ids.splice(at, 0, ...list.filter((id) => moved.includes(id)));
  return { ids, waits };
}

/**
 * The cards a drag inside a kept-sorted column can reorder: those tied with
 * `moved` (same priority and due date…), in the order of `ids` (the list after
 * the drop). The others keep the place their sort gives them.
 */
export function tiedWith<T extends Sortable>(ids: string[], moved: string, cardOf: (id: string) => T | undefined, column: Pick<Column, "name" | "sort">, board: Pick<Board, "priorities">, today?: string): string[] {
  const compare = columnCompare(column, board, today);
  const card = cardOf(moved);
  if (!card) return ids;
  return ids.filter((id) => {
    const other = id === moved ? card : cardOf(id);
    return !!other && compare(card, other) === 0;
  });
}

export type DueFilter = "" | "overdue" | "today" | "week" | "none";
export const DUE_FILTERS: Exclude<DueFilter, "">[] = ["overdue", "today", "week", "none"];

/** Due date filter: late, due today, within the next 7 days (late included), no due date. */
export function matchesDue(card: Pick<Card, "due">, filter: DueFilter, today = toISODate(new Date()), inAWeek = addDays(7)): boolean {
  switch (filter) {
    case "":
      return true;
    case "overdue":
      return !!card.due && card.due < today;
    case "today":
      return card.due === today;
    case "week":
      return !!card.due && card.due <= inAWeek;
    case "none":
      return !card.due;
  }
}

/** The filter bar's text: in the title or description, or the card's number (« 42 », « SOL-42 »). */
export function matchesQuery(board: Pick<Board, "key" | "formerKeys">, card: Pick<Card, "number" | "title" | "description">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const ref = parseRef(q) ?? (/^\d+$/.test(q) ? { key: board.key ?? "", number: Number(q) } : null);
  // Its former keys too (TOD-277): « AS-30 » still finds TS-30.
  if (ref && card.number === ref.number && (!board.key || ref.key === board.key || !!board.formerKeys?.includes(ref.key))) return true;
  return card.title.toLowerCase().includes(q) || card.description.toLowerCase().includes(q);
}

/** What a board's filter bar holds; kept per board on this computer, so it is there again next time. */
export interface BoardFilter {
  query: string;
  labels: string[];
  priorities: string[];
  due: DueFilter;
  /** Only a parent card and those grouped under it (TOD-266). */
  parent?: string;
}

export const NO_FILTER: BoardFilter = { query: "", labels: [], priorities: [], due: "" };
const key = (boardId: string) => `todoom-filter-${boardId}`;

export function loadFilter(boardId: string): BoardFilter {
  try {
    const saved = JSON.parse(localGet(key(boardId)) ?? "null");
    if (!saved || typeof saved !== "object") return NO_FILTER;
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return {
      query: typeof saved.query === "string" ? saved.query : "",
      labels: strings(saved.labels),
      priorities: strings(saved.priorities),
      due: DUE_FILTERS.includes(saved.due) ? saved.due : "",
      ...(typeof saved.parent === "string" && isId(saved.parent) ? { parent: saved.parent } : {}),
    };
  } catch {
    return NO_FILTER;
  }
}

export function saveFilter(boardId: string, filter: BoardFilter) {
  localSet(key(boardId), JSON.stringify(filter));
}
