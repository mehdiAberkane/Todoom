// Handing a card back once the work is done, or has failed (TOD-328): its report, the column
// it goes to, and what is missing for the user who reads it.

import type { Board, Card, CardComment, Column } from "../../src/types";
import { columnKind } from "../../src/lib/categoryView";
import { isReviewColumn } from "../../src/lib/links";

export interface HandBack {
  /** What was done, and in which commits. */
  done: string;
  /** What was really checked, and how; « rien » is an answer, nothing isn't. */
  tested: string;
  /** What was not checked. */
  toCheck: string;
  mergeRequestUrl?: string;
  /** The work did not succeed: the card goes to « Echec ». */
  failed?: boolean;
  /** Column to put it in, when the board has several for the review. */
  column?: string;
  conversation?: string;
}

/** The report, in its three parts, in the language of the settings. */
export function reportOf(back: HandBack, lang: "fr" | "en"): string {
  const [done, tested, toCheck] = lang === "fr" ? ["Fait", "Testé", "À vérifier"] : ["Done", "Tested", "To check"];
  return `**${done}**\n${back.done.trim()}\n\n**${tested}**\n${back.tested.trim()}\n\n**${toCheck}**\n${back.toCheck.trim()}`;
}

/** Where a card handed back goes by itself: the first column for the review, or « Echec ». */
export const columnFor = (board: Board, failed?: boolean): Column | undefined =>
  board.columns.find((c) => (failed ? columnKind(c) === "failed" : isReviewColumn(c)));

/** What the user will miss when they open a card put for review, said to the agent; null when nothing is. */
export function missingForReview(card: Card, board: Board, comments: CardComment[]): string | null {
  const since = card.claimedBy?.at;
  const said = comments.some((c) => !since || Date.parse(c.createdAt) >= Date.parse(since));
  const missing = [
    ...(said ? [] : [since ? "no comment since the card was taken: add_comment what was done, tested, and left to check" : "no comment: add_comment what was done, tested, and left to check"]),
    ...(board.repo && !card.mergeRequest ? ["no pull / merge request address, on a board with a repository: update_card (mergeRequestUrl), if there is one"] : []),
  ];
  return missing.length ? `Put for review with ${missing.join("; and ")}. hand_back does the whole hand over in one call.` : null;
}
