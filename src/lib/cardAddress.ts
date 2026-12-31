// The address of a card in the served interface (TOD-333): `…/#card=<id or TOD-12>`. After the
// « # », so that it is never sent to the server nor written in a proxy's journal.
import type { Located } from "./links";
import { refOf } from "./shortid";

export const cardHash = (cardId: string) => `#card=${encodeURIComponent(cardId)}`;

/** What an address asks for, or null. */
export function askedCard(hash: string): string | null {
  const asked = new URLSearchParams(hash.replace(/^#/, "")).get("card")?.trim();
  return asked || null;
}

/** The card of that id, else of that short id, or null when there is none. */
export function cardAt(asked: string, index: ReadonlyMap<string, Located>): Located | null {
  const byId = index.get(asked);
  if (byId) return byId;
  const ref = asked.toUpperCase();
  for (const l of index.values()) if (refOf(l.board, l.card)?.toUpperCase() === ref) return l;
  return null;
}
