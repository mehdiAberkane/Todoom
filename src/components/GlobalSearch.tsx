import { useEffect, useId, useMemo, useState } from "react";
import type { Board, Card, CardComment } from "../types";
import type { ColdData } from "../lib/coldStorage";
import { searchCards } from "../lib/search";
import { refOf } from "../lib/shortid";
import { t } from "../lib/i18n";
import { Modal } from "./ui";

/** Search window over every board; Enter or a click opens the card in its board. */
export function GlobalSearch({
  boards,
  cards,
  comments,
  onOpen,
  loadCold,
  onRestoreCold,
  onClose,
}: {
  boards: Board[];
  cards: Record<string, Card[]>;
  comments: Record<string, CardComment[]>;
  onOpen: (boardId: string, cardId: string) => void;
  /** Reads the cards filed away (TOD-122), once, when the search opens. */
  loadCold: () => Promise<ColdData>;
  /** Puts a card filed away back on its board, then opens it. */
  onRestoreCold: (board: Board, card: Card, cold: ColdData) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  // The field keeps the focus: the list says which line the arrows are on (TOD-255).
  const listId = useId();
  const [cold, setCold] = useState<ColdData | null>(null);
  useEffect(() => {
    let current = true;
    // Unreadable, the search goes on with the cards on the boards.
    loadCold().then((c) => current && setCold(c), () => {});
    return () => {
      current = false;
    };
  }, [loadCold]);
  const apart = useMemo(() => new Set((cold?.cards ?? []).map((c) => c.id)), [cold]);
  const all = useMemo(() => {
    if (!cold?.cards.length) return { cards, comments };
    const byBoard: Record<string, Card[]> = { ...cards };
    for (const c of cold.cards) byBoard[c.boardId] = [...(byBoard[c.boardId] ?? []), c];
    return { cards: byBoard, comments: { ...cold.comments, ...comments } };
  }, [cards, comments, cold]);
  const results = useMemo(() => searchCards(query, boards, all.cards, all.comments), [query, boards, all]);

  const open = (i: number) => {
    const r = results[i];
    // A trashed board is hidden: its cards can be found but not opened until it is restored.
    if (!r || r.board.archivedAt) return;
    if (apart.has(r.card.id)) {
      if (cold) onRestoreCold(r.board, r.card, cold);
      onClose();
      return;
    }
    onOpen(r.board.id, r.card.id);
    onClose();
  };

  return (
    <Modal onClose={onClose} className="search-modal">
      <input aria-label={t("search.placeholder")}
        className="search-input"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-activedescendant={results[selected] ? `${listId}-${selected}` : undefined}
        autoFocus
        placeholder={t("search.placeholder")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setSelected(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelected((s) => Math.min(s + 1, results.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelected((s) => Math.max(s - 1, 0));
          }
          else if (e.key === "Enter") open(selected);
        }}
      />
      {query.trim() && (
        <ul className="search-results" id={listId} role="listbox" aria-label={t("search.results")}>
          {results.map((r, i) => {
            const column = r.board.columns.find((c) => c.id === r.card.columnId)?.name;
            const where = r.board.archivedAt ? t("search.trashedBoard") : r.card.archivedAt ? t("search.archived") : column;
            return (
              <li key={r.card.id} role="presentation">
                <button
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  tabIndex={-1}
                  className={`search-result ${i === selected ? "selected" : ""} ${r.card.archivedAt || r.board.archivedAt ? "off" : ""}`}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => open(i)}
                  disabled={!!r.board.archivedAt}
                >
                  <span className="search-title">
                    {refOf(r.board, r.card) && <span className="card-ref">{refOf(r.board, r.card)}</span>}
                    {r.card.title}
                  </span>
                  <span className="search-where muted">
                    {r.board.name}
                    {where && ` · ${where}`}
                    {apart.has(r.card.id) && !r.board.archivedAt && (
                      <span className="search-restore" title={t("search.restoreTitle")}>
                        {" "}
                        · ↩ {t("search.restore")}
                      </span>
                    )}
                  </span>
                  {r.field !== "title" && r.field !== "ref" && (
                    <span className="search-snippet muted">
                      {t(`search.in.${r.field}`)} : {r.snippet}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
          {results.length === 0 && <li className="muted search-empty">{t("search.none")}</li>}
        </ul>
      )}
      <div className="search-hint muted">{t("search.hint")}</div>
    </Modal>
  );
}
