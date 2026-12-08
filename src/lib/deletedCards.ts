// The cards deleted here whose attached files are still on disk, because the
// deletion could be undone: remembered on this computer, so closing the app then
// doesn't leave them for good (TOD-159). Only cards deleted here: a card missing
// from the folder may just not be downloaded yet.
import type { Card } from "../types";
import { localGet, localSet } from "./utils";
import { isId } from "./validate";

const KEY = "todoom-deleted-cards";

export interface DeletedCard {
  boardId: string;
  cardId: string;
}

export function deletedCards(): DeletedCard[] {
  try {
    const list: unknown = JSON.parse(localGet(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((d): d is DeletedCard => isId(d?.boardId) && isId(d?.cardId)) : [];
  } catch {
    return [];
  }
}

const save = (list: DeletedCard[]) => localSet(KEY, JSON.stringify(list));
const others = (cardId: string) => deletedCards().filter((d) => d.cardId !== cardId);

export const rememberDeleted = (boardId: string, cardId: string) => save([...others(cardId), { boardId, cardId }]);
export const forgetDeleted = (cardId: string) => save(others(cardId));

/** Those whose card is still gone: their files can be removed. The list is emptied. */
export function takeDeleted(cards: Record<string, Card[]>): DeletedCard[] {
  const there = new Set(Object.values(cards).flatMap((list) => list.map((c) => c.id)));
  const gone = deletedCards().filter((d) => !there.has(d.cardId));
  save([]);
  return gone;
}
