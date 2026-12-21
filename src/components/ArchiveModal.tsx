import { useEffect, useState } from "react";
import type { Board, Card, Label } from "../types";
import { COLD_AFTER_DAYS, EMPTY_COLD, type ColdData } from "../lib/coldStorage";
import { formatDateTime } from "../lib/utils";
import { t } from "../lib/i18n";
import { DangerButton, Modal } from "./ui";

interface Props {
  board: Board;
  /** Archived cards of the board. */
  cards: Card[];
  onRestore: (card: Card) => void;
  onDelete: (card: Card) => void;
  /** Reads the cards filed away (TOD-122): only when the window opens. */
  loadCold: () => Promise<ColdData>;
  onRestoreCold: (card: Card, cold: ColdData) => void;
  onDeleteCold: (card: Card) => void;
  onClose: () => void;
}

export function ArchiveModal({ board, cards: live, onRestore, onDelete, loadCold, onRestoreCold, onDeleteCold, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [cold, setCold] = useState<ColdData | null>(null);
  const [coldError, setColdError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    loadCold().then(
      (c) => current && setCold(c),
      (e) => {
        if (!current) return;
        setCold(EMPTY_COLD);
        setColdError(String(e));
      },
    );
    return () => {
      current = false;
    };
  }, [loadCold]);
  const apart = new Set((cold?.cards ?? []).map((c) => c.id));
  // Once restored or deleted, a card filed away leaves the list at once.
  const dropCold = (card: Card) => setCold((c) => c && { ...c, cards: c.cards.filter((x) => x.id !== card.id) });
  const cards = [...live, ...(cold?.cards ?? []).filter((c) => !live.some((l) => l.id === c.id))];
  const q = query.trim().toLowerCase();
  const shown = cards
    .filter((c) => !q || c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  const columnName = (id: string) => board.columns.find((c) => c.id === id)?.name;

  return (
    <Modal onClose={onClose} className="archive-modal">
      <div className="modal-head">
        <h3>{t("archive.title", { name: board.name })}</h3>
        <button className="icon-btn" onClick={onClose} title={t("common.closeEsc")}>
          ✕
        </button>
      </div>

      {cards.length > 5 && (
        <input aria-label={t("archive.search")} className="archive-search" placeholder={t("archive.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
      )}

      {coldError && <p className="error-box">{t("archive.readError", { error: coldError })}</p>}
      {cards.length === 0 ? (
        <p className="muted archive-empty">{cold ? t("archive.empty") : t("archive.loading")}</p>
      ) : (
        <ul className="archive-list">
          {shown.map((card) => {
            const labels = card.labels.map((id) => board.labels.find((l) => l.id === id)).filter((l): l is Label => !!l);
            return (
              <li key={card.id}>
                <div className="archive-info">
                  <div className="archive-title">{card.title}</div>
                  <div className="archive-meta">
                    {labels.map((l) => (
                      <span key={l.id} className="card-label" style={{ background: l.color }}>
                        {l.name}
                      </span>
                    ))}
                    <span>{columnName(card.columnId) ?? t("describe.deletedColumn")}</span>
                    {card.archivedAt && (
                      <span title={apart.has(card.id) ? t("archive.apart", { days: COLD_AFTER_DAYS }) : undefined}>
                        · {t("archive.archivedOn", { date: formatDateTime(card.archivedAt) })}
                        {apart.has(card.id) && " · 🗄"}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  className="btn-ghost small"
                  onClick={() => {
                    if (!apart.has(card.id) || !cold) return onRestore(card);
                    onRestoreCold(card, cold);
                    dropCold(card);
                  }}
                  title={t("archive.restoreTitle")}
                >
                  {t("common.restore")}
                </button>
                <DangerButton
                  className="small"
                  onConfirm={() => {
                    if (!apart.has(card.id)) return onDelete(card);
                    onDeleteCold(card);
                    dropCold(card);
                  }}
                  confirmLabel={t("archive.deleteQ")}
                >
                  🗑
                </DangerButton>
              </li>
            );
          })}
          {shown.length === 0 && <li className="muted">{t("archive.noMatch")}</li>}
        </ul>
      )}
    </Modal>
  );
}
