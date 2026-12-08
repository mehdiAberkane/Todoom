import type { Board, Card } from "../types";
import { refOf } from "../lib/shortid";
import { formatDue } from "../lib/utils";
import { orderColumn } from "../lib/sorting";
import { viewCards, type SavedView } from "../lib/views";
import { t, tn } from "../lib/i18n";

interface Props {
  view: SavedView;
  boards: Board[];
  cards: Record<string, Card[]>;
  onOpenCard: (boardId: string, cardId: string) => void;
  onDelete: () => void;
}

/** A view of every board (TOD-166): its cards, board by board and column by column. */
export function ViewPage({ view, boards, cards, onOpenCard, onDelete }: Props) {
  const found = boards.flatMap((board) => {
    const all = cards[board.id] ?? [];
    const shown = new Set(viewCards(board, all, view).map((c) => c.id));
    // Each column in the order the board shows it: ordered whole, then narrowed to the view.
    const ordered = board.columns.flatMap((column) =>
      orderColumn(all.filter((c) => c.columnId === column.id && !c.archivedAt), column, board)
        .filter((c) => shown.has(c.id))
        .map((card) => ({ card, column })),
    );
    return ordered.length ? [{ board, ordered }] : [];
  });
  const total = found.reduce((n, b) => n + b.ordered.length, 0);
  return (
    <div className="view-page">
      <header className="metrics-head">
        <h1>☆ {view.name}</h1>
        <span className="board-stats">{tn("board.cards", total)}</span>
        <button className="btn-ghost small" onClick={onDelete}>
          {t("views.delete")}
        </button>
      </header>
      {!total && <p className="muted">{t("views.empty")}</p>}
      {found.map(({ board, ordered }) => (
        <section key={board.id} className="view-board">
          <h2>{board.name}</h2>
          <ul>
            {ordered.map(({ card, column }) => (
              <li key={card.id}>
                <button className="view-card" onClick={() => onOpenCard(board.id, card.id)}>
                  {refOf(board, card) && <span className="card-ref">{refOf(board, card)}</span>}
                  <span className="view-title">{card.title}</span>
                  <span className="muted">
                    {column.name}
                    {card.due ? ` · ${formatDue(card.due)}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
