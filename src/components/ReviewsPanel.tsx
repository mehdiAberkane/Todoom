import { useCallback, useEffect, useState } from "react";
import { Spinner } from "./ui";
import type { Board, Card } from "../types";
import { backend } from "../lib/backend";
import { t } from "../lib/i18n";
import { refOf } from "../lib/shortid";
import { openExternal } from "../lib/open";
import { cardOfReview, openSections, parseRepo, reviewLineState, repoKey, repoUrl, shownRelease, type BranchCi, type Release, type Repo, type Review, type ReviewError } from "../lib/reviews";
import { canRefreshAll, FRESH_MS, lastReviewRead, onReviewRead, readReviews, refreshAllReviews, type ReviewRead } from "../lib/reviewCache";
import { parsePlugin } from "../lib/wpPlugin";
import { Consent } from "./Consent";
import { PluginSection } from "./PluginSection";
import { SvnSection } from "./SvnSection";
import { boardSvn } from "../lib/svn";
import { reviewErrorText } from "../lib/reviewErrorText";
import { formatDuration } from "../lib/timeline";
import { formatDateTime, localGet, localSet } from "../lib/utils";

/**
 * The open pull requests / merge requests of the board's repository and their
 * CI, beside the columns. Read through gh or glab (already signed in on this
 * computer); refreshed every minute while the panel is open and visible, unless the
 * watch has just asked (reviewCache.ts).
 */
export function ReviewsPanel({ board, cards, onOpenCard, onNewCard, onEditRepo, onClose }: {
  board: Board;
  cards: Card[];
  onOpenCard: (id: string) => void;
  /** Makes a card of a question or a review, and opens it. */
  onNewCard: (title: string, description: string) => void;
  /** Opens the board's context page, where the repository is set. */
  onEditRepo: () => void;
  onClose: () => void;
}) {
  const repo = parseRepo(board.repo);
  const plugin = parsePlugin(board.plugin);
  const svn = boardSvn(board);
  const key = repo ? repoKey(repo) : "";
  // The last answer, the watch's as well as this panel's (TOD-251).
  const [read, setRead] = useState<ReviewRead | null>(() => lastReviewRead(key));
  const [loading, setLoading] = useState(false);
  const sets = read?.sets ?? null;
  const error = read?.error ?? null;
  // The host's question and the repository's are one here: both are about this repository.
  const allowHere = async (host: string | null) => {
    if (host) await backend.setForgeHost(host, true);
    await backend.setForgeRepos([key], true);
    await refresh();
  };
  const refuse = (error: ReviewError) =>
    ("host" in error ? backend.setForgeHost(error.host, false) : backend.setForgeRepos([key], false)).then(() => refresh()).catch(() => {});

  const refresh = useCallback(async (maxAge = 0) => {
    const r = parseRepo(key ? board.repo : undefined);
    if (!r) return;
    setLoading(true);
    // The answer comes through onReviewRead, or is the one shown already.
    await readReviews(r, maxAge);
    setLoading(false);
    // board.repo is read through key, which changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    setRead(lastReviewRead(key));
    if (!key) return;
    const stop = onReviewRead((k, answer) => k === key && setRead(answer));
    refresh(FRESH_MS);
    const id = window.setInterval(() => {
      // A little under a minute, or an answer of this very timer would always look recent.
      if (document.visibilityState === "visible") refresh(FRESH_MS - 5000);
    }, FRESH_MS);
    return () => {
      stop();
      window.clearInterval(id);
    };
  }, [key, refresh]);

  return (
    <aside className="reviews-panel" aria-label={t("reviews.title")}>
      <div className="reviews-head">
        <h3>{repo?.forge === "gitlab" ? t("reviews.titleGitlab") : t("reviews.title")}</h3>
        {repo && (
          <button className="icon-btn" onClick={() => refresh()} disabled={loading} title={t("reviews.refresh")}>
            {loading ? "…" : "⟳"}
          </button>
        )}
        <button className="icon-btn" onClick={onClose} title={t("reviews.hide")}>
          ✕
        </button>
      </div>

      {!repo ? (
        // Followed by its plugin or its SVN repository alone: no other to ask for.
        (plugin || svn) && !board.repo ? null : <div className="reviews-empty">
          <p>{board.repo ? t("reviews.badRepo", { repo: board.repo }) : t("reviews.noRepo")}</p>
          <button className="btn-ghost small" onClick={onEditRepo}>
            {t("reviews.setRepo")}
          </button>
        </div>
      ) : (
        <>
          <button className="reviews-repo link-btn" onClick={() => openExternal(repoUrl(repo))} title={t("reviews.openRepo")}>
            {repo.host}/{repo.path}
          </button>
          {error && (error.code === "unapproved" || error.code === "refused") ? (
            <Consent
              title={t(error.code === "unapproved" ? "reviews.host.ask" : "reviews.host.refused", { host: error.host })}
              why={t("reviews.host.why", { host: error.host })}
              onAllow={() => allowHere(error.host).catch(() => {})}
              onRefuse={error.code === "unapproved" ? () => refuse(error) : undefined}
            />
          ) : error && (error.code === "unapprovedrepo" || error.code === "refusedrepo") ? (
            <Consent
              title={t(error.code === "unapprovedrepo" ? "reviews.repo.ask" : "reviews.repo.refused", { repo: error.repo })}
              why={t("reviews.repo.askWhy")}
              onAllow={() => allowHere(null).catch(() => {})}
              onRefuse={error.code === "unapprovedrepo" ? () => refuse(error) : undefined}
            />
          ) : (
            error && <ReviewErrorText error={error} />
          )}
          {sets && (
            <ReviewSections open={sets.open} merged={sets.merged} release={shownRelease(sets.release)} main={sets.main} repo={repo} board={board} cards={cards} onOpenCard={onOpenCard} />
          )}
          {sets && read && <CheckedAgo at={read.at} />}
        </>
      )}
      {plugin && <PluginSection key={plugin} slug={plugin} board={board} tag={sets?.latestTag} cards={cards} onOpenCard={onOpenCard} onNewCard={onNewCard} onEditRepo={onEditRepo} />}
      {svn && <SvnSection key={`${svn.host}/${svn.path}`} repo={svn} board={board} cards={cards} onOpenCard={onOpenCard} />}
    </aside>
  );
}

/** « Vérifié il y a 2 min », kept true while it is shown, and the way to ask again for every repository. */
function CheckedAgo({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [at]);
  return (
    <p className="hint reviews-checked" title={formatDateTime(new Date(at).toISOString())}>
      {t("reviews.checkedAgo", { time: formatDuration(Math.max(0, now - at)) })}
      {canRefreshAll() && (
        <button className="link" onClick={refreshAllReviews} title={t("reviews.refreshAllTitle")}>
          {t("reviews.refreshAll")}
        </button>
      )}
    </p>
  );
}

const ROBOTS_FOLDED = "todoom-reviews-robots-folded";

/**
 * The panel's sections, top to bottom (TOD-207): the open ones of people and agents, by
 * what they ask for first; those of robots (Dependabot…), foldable; the state of the
 * repository (latest release, CI of the main branch); those merged in the last 24 hours.
 */
export function ReviewSections({
  open,
  merged,
  release,
  main,
  repo,
  board,
  cards,
  onOpenCard,
}: {
  open: Review[];
  merged: Review[];
  release: Release | null;
  main: BranchCi | null;
  repo: Repo;
  board: Board;
  cards: Card[];
  onOpenCard: (id: string) => void;
}) {
  const [robotsFolded, setRobotsFolded] = useState(() => localGet(ROBOTS_FOLDED) === "1");
  const { people, robots } = openSections(open);
  const list = (items: Review[], className = "reviews-list") => (
    <ul className={className}>
      {items.map((r) => (
        <ReviewItem key={r.url || r.number} review={r} repo={repo} board={board} cards={cards} onOpenCard={onOpenCard} />
      ))}
    </ul>
  );
  const foldRobots = () => {
    localSet(ROBOTS_FOLDED, robotsFolded ? "0" : "1");
    setRobotsFolded(!robotsFolded);
  };
  return (
    <>
      <section className="reviews-section">
        <h4 className="reviews-sub">{t("reviews.section.open", { n: people.length })}</h4>
        {people.length ? list(people) : <p className="muted reviews-empty">{t(robots.length ? "reviews.noneButRobots" : "reviews.none")}</p>}
      </section>
      {robots.length > 0 && (
        <section className="reviews-section">
          <h4 className="reviews-sub">
            <button className="reviews-fold link-btn" onClick={foldRobots} aria-expanded={!robotsFolded} title={t("reviews.section.robotsTitle")}>
              {robotsFolded ? "▸" : "▾"} {t("reviews.section.robots", { n: robots.length })}
            </button>
          </h4>
          {!robotsFolded && list(robots)}
        </section>
      )}
      {(release || main) && (
        <section className="reviews-section">
          <h4 className="reviews-sub">{t("reviews.section.state")}</h4>
          <ReleaseLine release={release} />
          <BranchCiLine ci={main} />
        </section>
      )}
      {merged.length > 0 && (
        <section className="reviews-section">
          <h4 className="reviews-sub">{t("reviews.merged")}</h4>
          {list(merged, "reviews-list merged")}
        </section>
      )}
    </>
  );
}

const CI_ICON = { running: <Spinner />, success: "✓", failure: "✕", none: "·" } as const;

/** « ◌ Release v0.16.1 in progress · since 18:09 »: the latest tag's build, under way or of the last day (TOD-78). */
export function ReleaseLine({ release }: { release: Release | null }) {
  if (!release) return null;
  return (
    <button className={`release-line status-line status-${release.state}`} onClick={() => openExternal(release.url)} title={t("reviews.release.open")}>
      <span className={`ci ci-${release.state}`}>{CI_ICON[release.state]}</span>
      <span className="release-text">{t(`reviews.release.${release.state}`, { tag: release.tag })}</span>
      <span className="muted">{release.state === "running" ? t("reviews.release.since", { date: formatDateTime(release.startedAt) }) : formatDateTime(release.updatedAt)}</span>
    </button>
  );
}

/** « ✕ CI of main failed · c07a0d2 · 11:02 »: the default branch's CI after a merge (TOD-110). */
export function BranchCiLine({ ci }: { ci: BranchCi | null }) {
  if (!ci) return null;
  return (
    <button className={`release-line status-line status-${ci.state}`} onClick={() => openExternal(ci.url)} title={t("reviews.main.open")}>
      <span className={`ci ci-${ci.state}`}>{CI_ICON[ci.state]}</span>
      <span className="release-text">{t(`reviews.main.${ci.state}`, { branch: ci.branch })}</span>
      <span className="muted">
        {ci.commit} · {ci.state === "running" ? t("reviews.release.since", { date: formatDateTime(ci.startedAt) }) : formatDateTime(ci.updatedAt)}
      </span>
    </button>
  );
}

/** One pull/merge request: CI, number and title (opens it), draft, author, its card. Merged: when instead of the CI. */
export function ReviewItem({ review: r, repo, board, cards, onOpenCard }: { review: Review; repo: Repo; board: Board; cards: Card[]; onOpenCard: (id: string) => void }) {
  const card = cardOfReview(r, cards);
  const cardRef = card ? refOf(board, card) : null;
  return (
    <li className={`review status-line status-${reviewLineState(r)}`}>
      {r.mergedAt ? (
        <span className="ci ci-merged" title={t("reviews.mergedAt", { date: formatDateTime(r.mergedAt) })}>
          ⑂
        </span>
      ) : (
        <span className={`ci ci-${r.ci}`} title={t(`reviews.ci.${r.ci}`)}>
          {CI_ICON[r.ci]}
        </span>
      )}
      <div className="review-main">
        <button className="review-title link-btn" onClick={() => openExternal(r.url)} title={t("reviews.open")}>
          <span className="review-number">{repo.forge === "gitlab" ? `!${r.number}` : `#${r.number}`}</span> {r.title}
        </button>
        <div className="review-meta">
          {r.draft && <span className="review-draft">{t("reviews.draft")}</span>}
          <span className="review-ci-text">{r.mergedAt ? t("reviews.mergedAt", { date: formatDateTime(r.mergedAt) }) : t(`reviews.ci.${r.ci}`)}</span>
          {r.author && <span>· {r.author}</span>}
          {card && (
            <button className="link-btn review-card" onClick={() => onOpenCard(card.id)} title={card.title}>
              · {cardRef ?? card.title}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

export function ReviewErrorText({ error }: { error: ReviewError }) {
  return <p className="reviews-error">{reviewErrorText(error)}</p>;
}
