// The MCP tool open_reviews (TOD-293): the open pull/merge requests of the boards'
// repositories, sorted as the application's panel does. Read only.
import { AT_ONCE, eachAtOnce } from "../src/lib/atOnce";
import { t } from "../src/lib/i18n";
import { reviewErrorText } from "../src/lib/reviewErrorText";
import { cardOfReview, hostAllowed, openSections, parseRepo, parseReviews, repoKey, reviewError, type Review } from "../src/lib/reviews";
import { boardRepos, watchedRepos, type WatchedRepo } from "../src/lib/reviewWatch";
import { refOf } from "../src/lib/shortid";
import type { Board, Card } from "../src/types";
import { forgeAccess, readReviews, type ForgeAccess } from "./forge";
import { TodoomError } from "./store";

/** The most the question brings for one repository (reviewQueries.json). */
export const MAX_OPEN = 50;

export interface ReviewsFrom {
  boards: Board[];
  /** Only this one's repository. */
  board?: Board;
  cards: (board: Board) => Card[];
}

/** The open pull/merge requests, asked now: those of people and agents, then those of robots. */
export async function openReviews({ boards, board, cards }: ReviewsFrom, read = readReviews, access: ForgeAccess = forgeAccess()) {
  const from = board ? [board] : boards;
  const named = boardRepos(from);
  if (board && !named.length) throw new TodoomError(`« ${board.name} » n'a pas de dépôt GitHub ou GitLab (todoom board ${board.key ?? "<tableau>"} --repo <adresse>)`);
  const watched = watchedRepos(from, access.hosts, access.repos);
  const found = new Map<Review, WatchedRepo>();
  const unread = new Map<string, string>();
  const cut: string[] = [];
  const name = (w: WatchedRepo) => `${w.repo.host}/${w.repo.path}`;
  await eachAtOnce(watched, AT_ONCE, async (w) => {
    try {
      const { open } = parseReviews(w.repo.forge, await read(w.repo.forge, w.repo.host, w.repo.path), Date.now(), w.repo.host);
      for (const review of open) found.set(review, w);
      if (open.length >= MAX_OPEN) cut.push(name(w));
    } catch (e) {
      unread.set(w.key, reviewErrorText(reviewError(e)));
    }
  });

  /** The card may be on any board naming this repository, not only the first one. */
  const cardOf = (review: Review, w: WatchedRepo) => {
    for (const b of boards) {
      const repo = b.archivedAt ? null : parseRepo(b.repo);
      if (!repo || repoKey(repo) !== w.key) continue;
      const card = cardOfReview(review, cards(b));
      if (card) return refOf(b, card);
    }
    return null;
  };
  const report = (review: Review) => {
    const w = found.get(review)!;
    const { number, title, author, draft, ci, branch, url, updatedAt } = review;
    return { board: w.board.name, repo: name(w), number, title, author, draft, ci, branch, url, updatedAt, card: cardOf(review, w) };
  };
  const { people, robots } = openSections([...found.keys()]);
  return {
    checkedAt: new Date().toISOString(),
    people: people.map(report),
    robots: robots.map(report),
    ...(cut.length ? { onlyLatest50: cut } : {}),
    // Not allowed here: said, never asked. Only the user allows one, in the application.
    notRead: named.flatMap((w) => {
      const why = access.repos[w.key] !== true || !hostAllowed(w.repo, access.hosts) ? t("ci.notAllowedHere") : unread.get(w.key);
      return why ? [{ board: w.board.name, repo: name(w), why }] : [];
    }),
  };
}
