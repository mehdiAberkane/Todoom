import { useMemo } from "react";
import type { Board, Card, CardComment } from "../types";
import { refOf } from "../lib/shortid";
import { formatDateTime, formatDue } from "../lib/utils";
import { claimLabel } from "../lib/claim";
import { COLUMN_ROLES } from "../lib/links";
import { priorityOf } from "../lib/priority";
import { viewRows, type SavedView } from "../lib/views";
import { t, tn } from "../lib/i18n";

interface Props {
  view: SavedView;
  boards: Board[];
  cards: Record<string, Card[]>;
  comments: Record<string, CardComment[]>;
  onOpenCard: (boardId: string, cardId: string) => void;
  /** Keeps what was changed here, for every computer. */
  onChange: (view: SavedView) => void;
  onDelete: () => void;
}

/** A view of every board (TOD-166): its cards in one list, by priority then due date (TOD-329). */
export function ViewPage({ view, boards, cards, comments, onOpenCard, onChange, onDelete }: Props) {
  const rows = useMemo(() => viewRows(view, boards, cards, comments), [view, boards, cards, comments]);
  const roles = view.roles ?? [];
  const toggleRole = (role: (typeof COLUMN_ROLES)[number]) => {
    const next = roles.includes(role) ? roles.filter((r) => r !== role) : [...roles, role];
    onChange({ ...view, roles: next.length ? next : undefined });
  };
  const asked = [view.query && `« ${view.query} »`, ...view.priorities, ...view.labels, view.due && t(`dueFilter.${view.due}`)].filter(Boolean).join(" · ");
  return (
    <div className="view-page">
      <header className="metrics-head">
        <h1>☆ {view.name}</h1>
        <span className="board-stats">{tn("board.cards", rows.length)}</span>
        <button className="btn-ghost small" onClick={onDelete}>
          {t("views.delete")}
        </button>
      </header>
      <div className="view-filters">
        {asked && <span className="muted">{asked}</span>}
        <span role="group" aria-label={t("views.roles")} className="view-roles" title={t("views.rolesTitle")}>
          {COLUMN_ROLES.map((role) => (
            <button key={role} className={`filter-chip ${roles.includes(role) ? "on" : ""}`} aria-pressed={roles.includes(role)} onClick={() => toggleRole(role)}>
              {t(`column.role.${role}`)}
            </button>
          ))}
        </span>
        <select aria-label={t("views.claim")} value={view.claim ?? ""} onChange={(e) => onChange({ ...view, claim: (e.target.value || undefined) as SavedView["claim"] })}>
          <option value="">{t("views.claimAny")}</option>
          <option value="taken">{t("views.claimTaken")}</option>
          <option value="free">{t("views.claimFree")}</option>
        </select>
        {!roles.length && (
          <label>
            <input type="checkbox" checked={!!view.closed} onChange={(e) => onChange({ ...view, closed: e.target.checked || undefined })} /> {t("views.closed")}
          </label>
        )}
      </div>
      {!rows.length && <p className="muted">{t("views.empty")}</p>}
      <ul>
        {rows.map(({ board, card }) => {
          const priority = priorityOf(board, card);
          const column = board.columns.find((c) => c.id === card.columnId);
          return (
            <li key={card.id}>
              <button className="view-card" onClick={() => onOpenCard(board.id, card.id)}>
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
                  {card.claimedBy && (
                    <span className="badge badge-claim" title={t("card.claimedTitle", { who: claimLabel(card.claimedBy), date: formatDateTime(card.claimedBy.at) })}>
                      👤 {[card.claimedBy.host, card.claimedBy.agent].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
                <span className="muted">
                  {board.name} · {column?.name}
                  {card.due ? ` · ${formatDue(card.due)}` : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
