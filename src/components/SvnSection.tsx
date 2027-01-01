import { useCallback, useEffect, useState } from "react";
import type { Board, Card } from "../types";
import { backend } from "../lib/backend";
import { t, tn } from "../lib/i18n";
import { openExternal } from "../lib/open";
import { reviewErrorText } from "../lib/reviewErrorText";
import { reviewError, type ReviewError } from "../lib/reviews";
import { refOf } from "../lib/shortid";
import { cardsOfMessage, parseSvnLog, svnKey, svnUrl, type SvnCommit, type SvnRepo } from "../lib/svn";
import { formatDateTime } from "../lib/utils";
import { Consent } from "./Consent";

/** Shown at once; the others unfold. */
const FIRST = 5;
const FRESH_MS = 10 * 60_000;
/** The last answers, while Todoom runs. */
const reads = new Map<string, { at: number; commits: SvnCommit[] }>();

/** The latest commits of the board's SVN repository, in the PR/MR panel (TOD-340). */
export function SvnSection({ repo, board, cards, onOpenCard }: { repo: SvnRepo; board: Board; cards: Card[]; onOpenCard: (id: string) => void }) {
  const { host, path } = repo;
  const url = svnUrl(repo);
  const [commits, setCommits] = useState<SvnCommit[] | null>(() => reads.get(url)?.commits ?? null);
  const [error, setError] = useState<ReviewError | null>(null);
  const refresh = useCallback(
    async (maxAge = 0) => {
      const last = reads.get(url);
      if (last && Date.now() - last.at < maxAge) return;
      try {
        const read = parseSvnLog(await backend.readSvn(host, path));
        reads.set(url, { at: Date.now(), commits: read });
        setCommits(read);
        setError(null);
      } catch (e) {
        setError(reviewError(e));
      }
    },
    [host, path, url],
  );
  useEffect(() => void refresh(FRESH_MS), [refresh]);
  const asked = error?.code === "unapprovedrepo" || error?.code === "refusedrepo";
  // Allowed with its plugin, whose section asks.
  const withPlugin = svnKey(repo).startsWith("wordpress:");
  if (asked && withPlugin && !board.svn) return null;
  const answer = (allowed: boolean) => backend.setForgeRepos([svnKey(repo)], allowed).then(() => refresh()).catch(() => {});
  const line = (c: SvnCommit) => (
    <li key={c.revision}>
      <span className="svn-message">{c.message || t("svn.noMessage")}</span>
      <span className="muted">
        r{c.revision}
        {c.author && ` · ${c.author}`}
        {c.date && ` · ${formatDateTime(c.date)}`}
      </span>
      {cardsOfMessage(c.message, board, cards).map((card) => (
        <button key={card.id} className="link-btn" onClick={() => onOpenCard(card.id)}>
          {refOf(board, card)} {card.title}
        </button>
      ))}
    </li>
  );
  const shown = asked ? null : commits;
  return (
    <section className="reviews-section plugin-section" aria-label={t("svn.title")}>
      <h4 className="reviews-sub">
        {t("svn.title")}
        <button className="icon-btn" onClick={() => void refresh()} title={t("svn.refresh")}>
          ⟳
        </button>
      </h4>
      <button className="reviews-repo link-btn" onClick={() => openExternal(url)} title={t("reviews.openRepo")}>
        {host}/{path}
      </button>
      {!shown && !error && <p className="muted">{t("svn.reading")}</p>}
      {asked && (
        <Consent
          title={t(error.code === "unapprovedrepo" ? "svn.ask" : "svn.refused", { repo: `${host}/${path}` })}
          why={t("svn.askWhy")}
          onAllow={() => void answer(true)}
          onRefuse={error.code === "unapprovedrepo" ? () => void answer(false) : undefined}
        />
      )}
      {error && !asked && <p className="reviews-error">{svnErrorText(error)}</p>}
      {shown && !shown.length && <p className="muted">{t("svn.none")}</p>}
      {shown && shown.length > 0 && <ul className="svn-commits">{shown.slice(0, FIRST).map(line)}</ul>}
      {shown && shown.length > FIRST && (
        <details>
          <summary>{tn("svn.more", shown.length - FIRST)}</summary>
          <ul className="svn-commits">{shown.slice(FIRST).map(line)}</ul>
        </details>
      )}
    </section>
  );
}

/** What went wrong, in the words of a repository read without an account. */
function svnErrorText(error: ReviewError): string {
  if (error.code === "notfound") return t("svn.notFound");
  if (error.code === "failed" && /^HTTP 40[13]$/.test(error.message)) return t("svn.private");
  if (error.code === "failed" && /^(HTTP (30\d|405|501)|not svn|unexpected answer)$/.test(error.message)) return t("svn.notSvn");
  return reviewErrorText(error);
}
