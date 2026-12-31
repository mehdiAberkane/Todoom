// Search across every board: short id, title, description, checklist,
// comments; archived cards included, trashed boards too (shown as such).

import type { Board, Card, CardComment } from "../types";
import { currentRef, parseRef, refOf } from "./shortid";

export type MatchField = "ref" | "title" | "description" | "checklist" | "comment";

export interface SearchResult {
  card: Card;
  board: Board;
  /** Where the words were found first, and the text around them. */
  field: MatchField;
  snippet: string;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const RANK: Record<MatchField, number> = { ref: 0, title: 1, description: 2, checklist: 3, comment: 4 };
const SNIPPET = 90;

type TextField = Exclude<MatchField, "ref">;
const FIELDS: TextField[] = ["title", "description", "checklist", "comment"];

function textOf(field: TextField, card: Card, ref: string | null, said: CardComment[] | undefined): string {
  if (field === "title") return `${ref ?? ""} ${card.title}`;
  if (field === "description") return card.description;
  return (field === "checklist" ? card.checklist : (said ?? [])).map((i) => i.text).join(" · ");
}

/**
 * The texts of a card, then of its comments, normalised once: a change makes a new
 * card, or a new list of comments (TOD-158, TOD-191). In the order of FIELDS.
 */
const ownText = new WeakMap<Card, { ref: string | null; texts: string[] }>();
const saidText = new WeakMap<CardComment[], string>();
function plainTexts(card: Card, ref: string | null, said: CardComment[] | undefined): string[] {
  let own = ownText.get(card);
  if (!own || own.ref !== ref) {
    own = { ref, texts: FIELDS.slice(0, 3).map((f) => plain(textOf(f, card, ref, undefined))) };
    ownText.set(card, own);
  }
  if (!said?.length) return own.texts;
  let spoken = saidText.get(said);
  if (spoken === undefined) {
    spoken = plain(textOf("comment", card, ref, said));
    saidText.set(said, spoken);
  }
  return [...own.texts, spoken];
}

/** Whether a card holds every word of `query`, wherever each is; its short id too. An empty query takes them all. */
export function matchesWords(query: string, board: Board, card: Card, said?: CardComment[]): boolean {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const texts = plainTexts(card, refOf(board, card), said);
  return words.every((w) => texts.some((text) => text.includes(w)));
}

/** A short piece of `text` around the first of `words`, on one line. */
function snippet(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const p = plain(flat);
  const at = Math.min(...words.map((w) => p.indexOf(w)).filter((i) => i >= 0));
  if (!Number.isFinite(at) || flat.length <= SNIPPET) return flat.slice(0, SNIPPET);
  const start = Math.max(0, at - 30);
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + SNIPPET)}${start + SNIPPET < flat.length ? "…" : ""}`;
}

/**
 * Cards matching every word of `query` (case and accents ignored), each word
 * anywhere in the card. "SOL-42" (or "sol-42") finds that card first.
 * Best first: by where the words are (title before description…), cards on
 * the board before archived ones, then the most recently changed.
 */
export function searchCards(
  query: string,
  boards: Board[],
  cards: Record<string, Card[]>,
  comments: Record<string, CardComment[]>,
  limit = 50,
  /** Only the cards it keeps (searchFilter.ts); given, an empty query lists them all. */
  keep?: (board: Board, card: Card) => boolean,
): SearchResult[] {
  const q = query.trim();
  if (!q && !keep) return [];
  // « AS-30 » finds TS-30 once the board's key went from AS to TS (TOD-277).
  const ref = parseRef(q);
  const wanted = ref && (currentRef(boards, q) ?? `${ref.key}-${ref.number}`);
  const words = plain(q).split(/\s+/).filter(Boolean);
  const results: (Omit<SearchResult, "snippet"> & { rank: number })[] = [];

  for (const board of boards) {
    for (const card of cards[board.id] ?? []) {
      if (keep && !keep(board, card)) continue;
      const cardRef = refOf(board, card);
      if (wanted && cardRef === wanted) {
        results.push({ card, board, field: "ref", rank: -1 });
        continue;
      }
      const texts = plainTexts(card, cardRef, comments[card.id]);
      if (!words.every((w) => texts.some((text) => text.includes(w)))) continue;
      // The first field holding one of the words says where the card was found.
      const field = words.length ? FIELDS[texts.findIndex((text) => words.some((w) => text.includes(w)))] : "title";
      results.push({ card, board, field, rank: RANK[field] });
    }
  }

  const off = (r: Pick<SearchResult, "card" | "board">) => Number(!!r.card.archivedAt || !!r.board.archivedAt);
  return results
    .sort((a, b) => a.rank - b.rank || off(a) - off(b) || b.card.updatedAt.localeCompare(a.card.updatedAt))
    .slice(0, limit)
    .map(({ rank: _rank, ...r }) => ({
      ...r,
      // The text around the words: only for the results shown.
      snippet: r.field === "ref" || r.field === "title" ? r.card.title : snippet(textOf(r.field, r.card, refOf(r.board, r.card), comments[r.card.id]), words),
    }));
}
