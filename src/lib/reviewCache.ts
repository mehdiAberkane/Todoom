// What gh or glab said of each repository, kept while Todoom runs and shared by the watch
// and the PR/MR panel (TOD-251): each used to launch its own, for the same answer.
import { backend, type Backend } from "./backend";
import { parseReviews, repoKey, reviewError, type Repo, type ReviewError, type ReviewSets } from "./reviews";

/** One answer: what was read, or why not, and when. */
export interface ReviewRead {
  at: number;
  sets: ReviewSets | null;
  error: ReviewError | null;
}

/** An answer this recent is shown as it is: opening the panel asks nothing again. */
export const FRESH_MS = 60_000;
/** gh or glab launched at the same time, at most. */
export const AT_ONCE = 4;

const reads = new Map<string, ReviewRead>();
const running = new Map<string, Promise<ReviewRead>>();
const listeners = new Set<(key: string, read: ReviewRead) => void>();

export const lastReviewRead = (key: string) => reads.get(key) ?? null;

/** Called at each answer, whoever asked. Returns what stops it. */
export function onReviewRead(listener: (key: string, read: ReviewRead) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * A repository's PR/MR: the last answer when it isn't older than `maxAge`, else asked now
 * (0: always). Asked twice at once, one launch answers both. An error is never kept as an
 * answer: allowed, signed in or back online since, the next one may work.
 */
export function readReviews(repo: Repo, maxAge: number, from: Pick<Backend, "listReviews"> = backend): Promise<ReviewRead> {
  const key = repoKey(repo);
  const last = reads.get(key);
  if (last?.sets && Date.now() - last.at < maxAge) return Promise.resolve(last);
  const already = running.get(key);
  if (already) return already;
  const asked = (async () => {
    let read: ReviewRead;
    try {
      const output = await from.listReviews(repo.forge, repo.host, repo.path);
      read = { at: Date.now(), sets: parseReviews(repo.forge, output, Date.now(), repo.host), error: null };
    } catch (e) {
      read = { at: Date.now(), sets: null, error: reviewError(e) };
    }
    reads.set(key, read);
    running.delete(key);
    for (const listener of listeners) listener(key, read);
    return read;
  })();
  running.set(key, asked);
  return asked;
}

/** Runs `work` on each item, `limit` at a time. */
export async function eachAtOnce<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// ---- « Tout rafraîchir » --------------------------------------------------------------

/** What the panel's button starts: the watch's whole look, when it runs. */
let refreshAll: (() => void) | null = null;
export const setRefreshAll = (run: (() => void) | null) => void (refreshAll = run);
export const canRefreshAll = () => refreshAll !== null;
export const refreshAllReviews = () => refreshAll?.();
