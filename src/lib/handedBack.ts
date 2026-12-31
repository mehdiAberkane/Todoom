// What a review looks for first (TOD-330): what the agent said it did, and its PR's CI.
import type { Card, CardComment } from "../types";
import type { CiState, Review } from "./reviews";

/** The latest comment an agent wrote: its report, or its last word on the card. */
export function lastReport(comments: readonly CardComment[]): CardComment | null {
  return comments.reduce<CardComment | null>((last, c) => (c.author.agent && (!last || c.createdAt > last.createdAt) ? c : last), null);
}

const key = (url: string) => url.replace(/\/+$/, "").toLowerCase();

/** The CI of each open PR/MR at the last look, by address. */
export function ciByUrl(reviews: Record<string, Review[]>): ReadonlyMap<string, CiState> {
  return new Map(Object.values(reviews).flatMap((list) => list.map((r) => [key(r.url), r.ci] as const)));
}

/** The CI of a card's PR/MR; « none » when it has none, isn't open any more, or wasn't read. */
export function ciOf(card: Pick<Card, "mergeRequest">, ci: ReadonlyMap<string, CiState>): CiState {
  return (card.mergeRequest?.state === "open" && ci.get(key(card.mergeRequest.url))) || "none";
}
