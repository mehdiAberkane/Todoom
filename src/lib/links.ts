// Links between cards, possibly on different boards. A link is stored on both
// cards, each with its own direction: "A depends on B" on A is "B blocks A" on B.

import type { Board, Card, CardLink, Column, LinkType } from "../types";

export const LINK_TYPES: LinkType[] = ["partOf", "hasPart", "dependsOn", "blocks", "duplicateOf", "duplicatedBy", "relatesTo"];

const INVERSE: Record<LinkType, LinkType> = {
  dependsOn: "blocks",
  blocks: "dependsOn",
  duplicateOf: "duplicatedBy",
  duplicatedBy: "duplicateOf",
  relatesTo: "relatesTo",
  partOf: "hasPart",
  hasPart: "partOf",
};

/** The same link seen from the other card; unknown types read as "related to". */
export const inverseOf = (type: string): LinkType => INVERSE[type as LinkType] ?? "relatesTo";

export const isLinkType = (type: string): type is LinkType => Object.prototype.hasOwnProperty.call(INVERSE, type);

/** The links this version knows: one of a type from a newer version stays in the file but isn't shown (TOD-94). */
export const knownLinks = (card: Card) => card.links.filter((l) => isLinkType(l.type));

/** `card` with its link to `targetId` set to `type`, replacing any other link between the two. */
export function withLink(card: Card, type: LinkType, targetId: string): Card {
  return { ...card, links: [...card.links.filter((l) => l.cardId !== targetId), { type, cardId: targetId }] };
}

export function withoutLink(card: Card, targetId: string): Card {
  return { ...card, links: card.links.filter((l) => l.cardId !== targetId) };
}

const DONE_NAMES = ["termine", "terminee", "fini", "fait", "done", "finished", "closed", "clos", "cloture"];
const ABANDONED_NAMES = ["abandonne", "abandonnee", "abandonnes", "abandon", "give up", "given up", "abandoned", "cancelled", "canceled", "annule", "annulee", "won't do", "wont do", "won't fix", "wontfix"];
const DOING_NAMES = ["en cours", "in progress", "doing"];
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/**
 * What a column means (TOD-205). « done »: finished, out of the work left, counted
 * as done; « abandoned »: given up, out of the work left and blocking nothing, but
 * not counted as done; « review »: waiting for the user's look; « doing », « todo ».
 */
export const COLUMN_ROLES = ["todo", "doing", "review", "done", "abandoned"] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

/** The role a column's name gives it (case and accents ignored); any other name is work to do. */
export function roleOfName(name: string): ColumnRole {
  const p = plain(name);
  if (DONE_NAMES.includes(p)) return "done";
  if (ABANDONED_NAMES.includes(p)) return "abandoned";
  if (REVIEW_NAMES.includes(p)) return "review";
  return DOING_NAMES.includes(p) ? "doing" : "todo";
}

/** The role chosen for a column, else the one its name gives. A role the app doesn't know is ignored. */
export function columnRole(column: Pick<Column, "name" | "role">): ColumnRole {
  return column.role && (COLUMN_ROLES as readonly string[]).includes(column.role) ? (column.role as ColumnRole) : roleOfName(column.name);
}

/** The role of a column known by its name only (history keeps names): the board's column of that name, else the name. */
export function roleByName(board: Pick<Board, "columns"> | undefined, name: string): ColumnRole {
  const column = board?.columns.find((c) => plain(c.name) === plain(name));
  return column ? columnRole(column) : roleOfName(name);
}

/**
 * The column whose cards are to take: the first one given the role « todo », else the one
 * named « À faire » (unless given another role). Not columnRole: an unknown name
 * (« Backlog ») counts as todo there, and its cards are not to take (TOD-229).
 */
export const takeColumn = <C extends Pick<Column, "name" | "role">>(columns: C[]): C | undefined =>
  columns.find((c) => c.role === "todo") ?? columns.find((c) => plain(c.name) === "a faire" && columnRole(c) === "todo");

export const isDoneColumn = (column: Pick<Column, "name" | "role">) => columnRole(column) === "done";
export const isReviewColumn = (column: Pick<Column, "name" | "role">) => columnRole(column) === "review";
/** Done or abandoned: no work left in it. */
export const isClosedColumn = (column: Pick<Column, "name" | "role">) => {
  const role = columnRole(column);
  return role === "done" || role === "abandoned";
};

const columnOfCard = (card: Card, board: Board | undefined) => board?.columns.find((c) => c.id === card.columnId);

/**
 * A card really done: archived, or in a « done » column (« Terminé », « Done »,
 * or chosen so). What metrics, the week's summary and routines count.
 */
export function isFinished(card: Card, board: Board | undefined): boolean {
  if (card.archivedAt) return true;
  const column = columnOfCard(card, board);
  return !!column && isDoneColumn(column);
}

/**
 * No work left on a card: finished, or given up (an « abandoned » column, TOD-205).
 * What the work left, the ✓, the calendar and reminders go by.
 */
export function isClosed(card: Card, board: Board | undefined): boolean {
  if (isFinished(card, board)) return true;
  const column = columnOfCard(card, board);
  return !!column && columnRole(column) === "abandoned";
}

/** A column name meaning finished: « Terminé », « Done »… (case and accents ignored). */
export const isDoneName = (name: string) => roleOfName(name) === "done";

/** Columns where cards wait for the user's review: taken in the order they arrived. */
const REVIEW_NAMES = ["a verifier", "a valider", "to review", "review", "in review"];
/** « A verifier » and its other names: work done, waiting for the user's review. */
export const isReviewName = (name: string) => roleOfName(name) === "review";

/** The board lets its cards stop blocking once they wait for review (TOD-102); off unless chosen. */
export const reviewUnblocks = (board: Board | undefined) => board?.dependencyDoneAt === "review";

/**
 * A card no longer holds back the cards that depend on it: finished, or in
 * « A verifier » on a board that says so (the board of this card, the one that
 * blocks). Only for blocking: what counts as really done (metrics, calendar,
 * the week's summary, archiving) stays isFinished.
 */
export function blocksNoMore(card: Card, board: Board | undefined): boolean {
  // A card given up will never be done: nothing waits for it any more (TOD-205).
  if (isClosed(card, board)) return true;
  if (!reviewUnblocks(board)) return false;
  const column = columnOfCard(card, board);
  return !!column && isReviewColumn(column);
}

export interface Located {
  card: Card;
  board: Board;
}

/** Every card by id, with its board, across all boards. */
export function indexCards(boards: Board[], cards: Record<string, Card[]>): Map<string, Located> {
  const index = new Map<string, Located>();
  for (const board of boards) for (const card of cards[board.id] ?? []) index.set(card.id, { card, board });
  return index;
}

/** Checklist items done: ticked, or turned into a card that is finished. */
export function checklistDone(card: Card, index: Map<string, Located>): number {
  return card.checklist.filter((i) => {
    const linked = i.cardId ? index.get(i.cardId) : undefined;
    return linked ? isFinished(linked.card, linked.board) : i.done;
  }).length;
}

/** The cards grouped under this one (TOD-266), those found on any board. */
export const partsOf = (card: Card, index: Map<string, Located>): Located[] =>
  card.links.filter((l) => l.type === "hasPart").flatMap((l) => index.get(l.cardId) ?? []);

/**
 * How far the cards grouped under this one are: finished, out of all but those given up
 * (they will never be done). Null for a card that groups none.
 */
export function partProgress(card: Card, index: Map<string, Located>): { done: number; total: number } | null {
  if (!card.links.some((l) => l.type === "hasPart")) return null;
  const parts = partsOf(card, index).filter((p) => isFinished(p.card, p.board) || !isClosed(p.card, p.board));
  return { done: parts.filter((p) => isFinished(p.card, p.board)).length, total: parts.length };
}

/** A card and the cards it is part of, up the chain: what a card can't be put under, lest it be part of itself. */
function ancestors(id: string, parentsOf: (id: string) => string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    stack.push(...parentsOf(next));
  }
  return seen;
}

/** Whether a link « partOf » / « hasPart » would make a card part of itself (TOD-266). */
export function createsPartCycle(fromId: string, type: string, toId: string, parentsOf: (id: string) => string[]): boolean {
  const [child, parent] = type === "partOf" ? [fromId, toId] : type === "hasPart" ? [toId, fromId] : [null, null];
  if (!child || !parent) return false;
  return ancestors(parent, parentsOf).has(child);
}

/** What a card is part of, from the cards of every board: for createsPartCycle. */
export const parentsIn = (index: Map<string, Located>) => (id: string) =>
  index.get(id)?.card.links.filter((l) => l.type === "partOf").map((l) => l.cardId) ?? [];

/** The board filter on a parent card (TOD-266): that card and those grouped under it. */
export const inGroup = (card: Pick<Card, "id" | "links">, parentId: string) =>
  card.id === parentId || card.links.some((l) => l.type === "partOf" && l.cardId === parentId);

/** The cards this one depends on that still hold it back (see blocksNoMore). */
export function openBlockers(card: Card, index: Map<string, Located>): Located[] {
  return card.links
    .filter((l: CardLink) => l.type === "dependsOn")
    .map((l) => index.get(l.cardId))
    .filter((t): t is Located => !!t && !blocksNoMore(t.card, t.board));
}
