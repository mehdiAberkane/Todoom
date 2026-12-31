// What narrows the search over every board (TOD-334): the work left only, a board or a
// category, labels, priority levels. Chosen in the window, or typed in the query:
// « tableau:TOD », « #Sécurité », « p1 ». Saved, it is a view (views.ts).
import type { Board, BoardCategory, Card, SavedView } from "../types";
import { isClosed } from "./links";
import { prioritiesOf } from "./priority";
import { idsOn } from "./views";

export interface SearchFilter {
  /** Neither finished, abandoned nor archived. */
  open: boolean;
  boardId: string | null;
  category: string | null;
  /** By name: each board has its own labels and levels. */
  labels: string[];
  priorities: string[];
}

export const ANY: SearchFilter = { open: false, boardId: null, category: null, labels: [], priorities: [] };

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const KINDS: Record<string, "board" | "category" | "label" | "priority"> = {
  tableau: "board",
  board: "board",
  categorie: "category",
  category: "category",
  etiquette: "label",
  label: "label",
  priorite: "priority",
  priority: "priority",
};

/** The one of that name, else the only one that starts so. */
function named<T>(list: T[], name: string, ...namesOf: ((x: T) => (string | undefined)[])[]): T | undefined {
  const wanted = plain(name);
  if (!wanted) return undefined;
  const has = (test: (n: string) => boolean) => list.filter((x) => namesOf.some((f) => f(x).some((n) => !!n && test(plain(n)))));
  const exact = has((n) => n === wanted);
  if (exact.length) return exact[0];
  const starts = has((n) => n.startsWith(wanted));
  return starts.length === 1 ? starts[0] : undefined;
}

/** Every label and priority level of these boards, by name, each once. */
export function namesOn(boards: Board[]) {
  const once = (names: string[]) => [...new Map(names.map((n) => [plain(n), n])).values()];
  return {
    labels: once(boards.flatMap((b) => b.labels.map((l) => l.name))).sort((a, b) => a.localeCompare(b)),
    // In the order of the levels: the most urgent first.
    priorities: once(boards.flatMap((b) => prioritiesOf(b).map((p, i) => ({ name: p.name, i }))).sort((a, b) => a.i - b.i).map((p) => p.name)),
  };
}

/** The words of a query, and what it asks besides. What names nothing known stays a word to look for. */
export function readQuery(query: string, boards: Board[], categories: BoardCategory[] = []): SearchFilter & { words: string } {
  const live = boards.filter((b) => !b.archivedAt);
  const all = namesOn(live);
  const found: SearchFilter & { words: string } = { ...ANY, labels: [], priorities: [], words: "" };
  const words: string[] = [];
  const pieces = query.matchAll(/(#|[\p{L}]+:)?("[^"]*"|[^\s"]+)|\S/gu);
  for (const [piece, prefix = "", raw = ""] of pieces) {
    const value = raw.replace(/^"|"$/g, "");
    const kind = prefix === "#" ? "label" : KINDS[plain(prefix.slice(0, -1))];
    const board = kind === "board" ? named(live, value, (b) => [b.key, ...(b.formerKeys ?? [])], (b) => [b.name]) : undefined;
    const category = kind === "category" ? named(categories, value, (c) => [c.name]) : undefined;
    const label = kind === "label" ? named(all.labels, value, (n) => [n]) : undefined;
    // « p1 » alone too; a level with a usual word for a name (« Urgent ») is asked with « priorité: ».
    const level = kind === "priority" || (!prefix && /^p\d$/i.test(value)) ? named(all.priorities, value, (n) => [n]) : undefined;
    if (board) found.boardId = board.id;
    else if (category) found.category = category.id;
    else if (label) found.labels.push(label);
    else if (level) found.priorities.push(level);
    else words.push(piece);
  }
  found.words = words.join(" ");
  return found;
}

/** What is typed and what is chosen, together; for the board, what is typed wins. */
export function bothFilters(typed: SearchFilter, chosen: SearchFilter): SearchFilter {
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const scoped = typed.boardId || typed.category ? typed : chosen;
  return { open: typed.open || chosen.open, boardId: scoped.boardId, category: scoped.category, labels: union(typed.labels, chosen.labels), priorities: union(typed.priorities, chosen.priorities) };
}

export const narrows = (f: SearchFilter) => f.open || !!f.boardId || !!f.category || f.labels.length > 0 || f.priorities.length > 0;

/** The view that shows the same cards, archived ones apart: no view has them. */
export const viewOfSearch = (id: string, name: string, words: string, f: SearchFilter): SavedView => ({
  id,
  name,
  boardId: f.boardId,
  query: words,
  labels: f.labels,
  priorities: f.priorities,
  due: "",
  ...(f.category && !f.boardId ? { category: f.category } : {}),
  ...(f.open ? {} : { closed: true }),
  page: true,
});

/** Whether a card is one the filter keeps. */
export function searchKeeps(f: SearchFilter): (board: Board, card: Card) => boolean {
  const asked = viewOfSearch("search", "", "", f);
  const ids = new Map<Board, ReturnType<typeof idsOn>>();
  return (board, card) => {
    if (f.boardId ? board.id !== f.boardId : f.category && board.category !== f.category) return false;
    if (f.open && (board.archivedAt || isClosed(card, board))) return false;
    if (!ids.has(board)) ids.set(board, idsOn(board, asked));
    const on = ids.get(board);
    return !!on && on.labels.every((l) => card.labels.includes(l)) && (!on.priorities.length || (!!card.priority && on.priorities.includes(card.priority)));
  };
}
