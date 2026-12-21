// Categories of boards in the sidebar (TOD-203): « En cours », « En pause », or one
// application whose parts are several boards. Their list (name, order) is in the shared
// settings; each board says its own in board.json, so placing a board writes only it.
// Whether a category is folded is each computer's own (localStorage here).

import type { Board, BoardCategory } from "../types";
import { isId, LIMITS } from "./validate";
import { localGet, localSet } from "./utils";

/** As many categories as columns on a board: far above any real use. */
export const MAX_CATEGORIES = LIMITS.columns;

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export interface BoardGroup {
  category: BoardCategory;
  boards: Board[];
}

/** The boards as the sidebar shows them: those of no category first, then each category with its own, in the order given. */
export interface SidebarGroups {
  loose: Board[];
  groups: BoardGroup[];
}

/** A board whose category is unknown (deleted, or not synced yet) shows with those of none. */
export function groupBoards(boards: Board[], categories: BoardCategory[] = []): SidebarGroups {
  const known = new Set(categories.map((c) => c.id));
  return {
    loose: boards.filter((b) => !b.category || !known.has(b.category)),
    groups: categories.map((category) => ({ category, boards: boards.filter((b) => b.category === category.id) })),
  };
}

/** The work left on a category's boards, added up; 0 shows the ✓ of a board where all is done. */
export const workLeftOf = (group: BoardGroup, counts: Record<string, number>) => group.boards.reduce((n, b) => n + (counts[b.id] ?? 0), 0);

/** Items of the sidebar's sortable list: the board ids, and a header per category (a board id never holds « : »). */
export const headerItem = (categoryId: string) => `category:${categoryId}`;

/** The category of a header item, null for a board. */
export const headerOf = (item: string) => (item.startsWith("category:") ? item.slice("category:".length) : null);

/** The sidebar's list top to bottom: boards of no category, then each category's header and, unless folded, its boards. */
export function sidebarItems({ loose, groups }: SidebarGroups, folded: ReadonlySet<string>): string[] {
  return [
    ...loose.map((b) => b.id),
    ...groups.flatMap((g) => [headerItem(g.category.id), ...(folded.has(g.category.id) ? [] : g.boards.map((b) => b.id))]),
  ];
}

/**
 * Where a board dragged onto another item of the list lands: in the category whose header is
 * above it (null: none), among that category's boards in their new order. Dropped on a folded
 * category, it goes last in it. Null when nothing moves.
 */
export function dropBoard(groups: SidebarGroups, folded: ReadonlySet<string>, movedId: string, overId: string): { category: string | null; ids: string[] } | null {
  const items = sidebarItems(groups, folded);
  const from = items.indexOf(movedId);
  const to = items.indexOf(overId);
  if (from < 0 || to < 0 || from === to || headerOf(movedId)) return null;
  const moved = [...items];
  moved.splice(to, 0, ...moved.splice(from, 1));
  const at = moved.indexOf(movedId);
  let start = 0;
  let category: string | null = null;
  for (let i = at - 1; i >= 0; i--) {
    category = headerOf(moved[i]);
    if (category) {
      start = i + 1;
      break;
    }
  }
  if (category && folded.has(category)) {
    const group = groups.groups.find((g) => g.category.id === category)!;
    return { category, ids: [...group.boards.map((b) => b.id).filter((id) => id !== movedId), movedId] };
  }
  const end = moved.findIndex((item, i) => i > at && headerOf(item));
  return { category, ids: moved.slice(start, end < 0 ? undefined : end) };
}

/**
 * The categories' new order when one, dragged by its header, is dropped on another item of the
 * list (TOD-269): in the place of the category that item belongs to, before it when going up,
 * after it when going down. The boards of no category stay above every category: dropped on
 * one of them, the category goes first. Null when nothing moves.
 */
export function dropCategory(groups: SidebarGroups, categories: BoardCategory[], movedItem: string, overId: string): BoardCategory[] | null {
  const moved = headerOf(movedItem);
  const from = categories.findIndex((c) => c.id === moved);
  if (from < 0) return null;
  const over = headerOf(overId) ?? groups.groups.find((g) => g.boards.some((b) => b.id === overId))?.category.id;
  const to = over === undefined ? 0 : categories.findIndex((c) => c.id === over);
  if (to < 0 || to === from) return null;
  const next = [...categories];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Why a name can't be a category's: empty, or another category's already. */
export function nameProblem(categories: BoardCategory[], name: string, exceptId?: string): "empty" | "taken" | null {
  const wanted = plain(name);
  if (!wanted) return "empty";
  return categories.some((c) => c.id !== exceptId && plain(c.name) === wanted) ? "taken" : null;
}

const cleanName = (name: string) => name.trim().slice(0, LIMITS.name);

/** The list with a new category last; unchanged when the name is refused or the list is full. */
export function addCategory(categories: BoardCategory[], name: string, id: string): BoardCategory[] {
  if (!isId(id) || nameProblem(categories, name) || categories.length >= MAX_CATEGORIES) return categories;
  return [...categories, { id, name: cleanName(name) }];
}

export function renameCategory(categories: BoardCategory[], id: string, name: string): BoardCategory[] {
  if (nameProblem(categories, name, id)) return categories;
  return categories.map((c) => (c.id === id ? { ...c, name: cleanName(name) } : c));
}

/** Its boards go back to those of no category: nothing else is lost. */
export const removeCategory = (categories: BoardCategory[], id: string) => categories.filter((c) => c.id !== id);

/** One place up (-1) or down (1) in the sidebar. */
export function moveCategory(categories: BoardCategory[], id: string, step: -1 | 1): BoardCategory[] {
  const i = categories.findIndex((c) => c.id === id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= categories.length) return categories;
  const next = [...categories];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

const FOLDED_KEY = "todoom-folded-categories";

/** The categories folded on this computer. */
export function loadFolded(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localGet(FOLDED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter(isId) : []);
  } catch {
    return new Set();
  }
}

export function saveFolded(folded: ReadonlySet<string>) {
  localSet(FOLDED_KEY, JSON.stringify([...folded]));
}
