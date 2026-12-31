import { useMemo, useState } from "react";
import type { Board, BoardCategory, Card, CardComment, HistoryEvent } from "../types";
import { claimLabel } from "../lib/claim";
import { priorityOf } from "../lib/priority";
import { reviewQueue } from "../lib/reviewQueue";
import { refOf } from "../lib/shortid";
import { formatDuration } from "../lib/timeline";
import { formatDateTime } from "../lib/utils";
import { t } from "../lib/i18n";
import { MrBadge } from "./CardTile";

/** Shown at first: the ones waiting longest; the rest on demand. */
const FIRST = 8;

/** The cards of every board waiting for the user's look, the oldest first (TOD-324). */
export function ReviewQueue({ boards, categories, cards, history, comments, only, onOpen }: {
  boards: Board[];
  categories: BoardCategory[];
  cards: Record<string, Card[]>;
  history: Record<string, Record<string, HistoryEvent[]>>;
  comments: Record<string, CardComment[]>;
  /** The projects picked on the page; none means all. */
  only: ReadonlySet<string>;
  /** `queue`: every card shown, in order, to go from one to the next. */
  onOpen: (boardId: string, cardId: string, queue: string[]) => void;
}) {
  // « b:<board> », « c:<category> », or nothing: every board.
  const [scope, setScope] = useState("");
  const [all, setAll] = useState(false);
  const queue = useMemo(
    () =>
      reviewQueue(boards, cards, history, comments, (b) => (!only.size || only.has(b.id)) && (!scope || (scope.startsWith("b:") ? b.id === scope.slice(2) : b.category === scope.slice(2)))),
    [boards, cards, history, comments, only, scope],
  );
  const now = Date.now();
  const shown = all ? queue : queue.slice(0, FIRST);
  return (
    <section className="review-queue" aria-label={t("queue.title")}>
      <div className="projects-head">
        <h2>{t("queue.title")}</h2>
        <span className="count">{queue.length}</span>
        <select aria-label={t("search.where")} value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="">{t("search.everywhere")}</option>
          {categories.length > 0 && (
            <optgroup label={t("search.categories")}>
              {categories.map((c) => (
                <option key={c.id} value={`c:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label={t("sidebar.boards")}>
            {boards.map((b) => (
              <option key={b.id} value={`b:${b.id}`}>
                {b.name}
              </option>
            ))}
          </optgroup>
        </select>
        <span className="hint">{t("queue.hint")}</span>
      </div>
      {!queue.length && <p className="muted">{t("queue.empty")}</p>}
      <ul>
        {shown.map(({ board, card, since, by }) => {
          const priority = priorityOf(board, card);
          return (
            <li key={card.id} className="queue-row">
              <button className="view-card" data-card-id={card.id} onClick={() => onOpen(board.id, card.id, queue.map((i) => i.card.id))}>
                <span className="queue-wait" title={formatDateTime(since)}>
                  {formatDuration(Math.max(0, now - Date.parse(since)))}
                </span>
                <span className="view-priority">
                  {priority && (
                    <span className="card-priority" style={{ "--prio": priority.color } as React.CSSProperties}>
                      {priority.name}
                    </span>
                  )}
                </span>
                {refOf(board, card) && <span className="card-ref">{refOf(board, card)}</span>}
                <span className="view-title">
                  {card.title}
                  {board.labels
                    .filter((l) => card.labels.includes(l.id))
                    .map((l) => (
                      <span key={l.id} className="card-label" style={{ background: l.color }}>
                        {l.name}
                      </span>
                    ))}
                </span>
                <span className="muted">
                  {board.name} · {board.columns.find((c) => c.id === card.columnId)?.name}
                  {by && ` · ${claimLabel(by)}`}
                </span>
              </button>
              {card.mergeRequest && <MrBadge url={card.mergeRequest.url} state={card.mergeRequest.state} />}
            </li>
          );
        })}
      </ul>
      {queue.length > FIRST && (
        <button className="btn-ghost small" onClick={() => setAll((a) => !a)}>
          {all ? t("queue.less") : t("queue.all", { n: queue.length })}
        </button>
      )}
    </section>
  );
}
