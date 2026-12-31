import { useEffect, useId, useMemo, useState } from "react";
import type { Board, BoardCategory, Card, CardComment, SavedView } from "../types";
import type { ColdData } from "../lib/coldStorage";
import { searchCards } from "../lib/search";
import { ANY, bothFilters, namesOn, narrows, readQuery, searchKeeps, viewOfSearch, type SearchFilter } from "../lib/searchFilter";
import { localGet, localSet, uid } from "../lib/utils";
import { SaveView } from "./SaveView";
import { refOf } from "../lib/shortid";
import { t } from "../lib/i18n";
import { Modal } from "./ui";

/** « Open only » is there again at the next search, on this computer. */
const OPEN_KEY = "todoom-search-open";

/** Search window over every board; Enter or a click opens the card in its board. */
export function GlobalSearch({
  boards,
  categories,
  cards,
  comments,
  onOpen,
  onSaveView,
  loadCold,
  onRestoreCold,
  onClose,
}: {
  boards: Board[];
  categories: BoardCategory[];
  cards: Record<string, Card[]>;
  comments: Record<string, CardComment[]>;
  onOpen: (boardId: string, cardId: string) => void;
  /** Keeps the search as a view, and shows it. */
  onSaveView: (view: SavedView) => void;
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
  const [chosen, setChosen] = useState<SearchFilter>(() => ({ ...ANY, open: localGet(OPEN_KEY) === "1" }));
  const choose = (change: Partial<SearchFilter>) => {
    setChosen((f) => ({ ...f, ...change }));
    setSelected(0);
    if (change.open !== undefined) localSet(OPEN_KEY, change.open ? "1" : "0");
  };
  const typed = useMemo(() => readQuery(query, boards, categories), [query, boards, categories]);
  const filter = useMemo(() => bothFilters(typed, chosen), [typed, chosen]);
  const names = useMemo(() => namesOn(boards.filter((b) => !b.archivedAt)), [boards]);
  // « Open only » alone lists nothing: it is a habit, not a search.
  const asks = !!typed.words || narrows({ ...filter, open: false });
  const results = useMemo(() => (asks ? searchCards(typed.words, boards, all.cards, all.comments, 50, narrows(filter) ? searchKeeps(filter) : undefined) : []), [asks, typed, filter, boards, all]);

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
      <div className="search-filters">
        <label>
          <input type="checkbox" checked={chosen.open} onChange={(e) => choose({ open: e.target.checked })} /> {t("search.openOnly")}
        </label>
        <select
          aria-label={t("search.where")}
          value={chosen.boardId ? `b:${chosen.boardId}` : chosen.category ? `c:${chosen.category}` : ""}
          onChange={(e) => choose({ boardId: e.target.value.startsWith("b:") ? e.target.value.slice(2) : null, category: e.target.value.startsWith("c:") ? e.target.value.slice(2) : null })}
        >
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
            {boards
              .filter((b) => !b.archivedAt)
              .map((b) => (
                <option key={b.id} value={`b:${b.id}`}>
                  {b.name}
                </option>
              ))}
          </optgroup>
        </select>
        <select aria-label={t("field.labels")} value={chosen.labels[0] ?? ""} onChange={(e) => choose({ labels: e.target.value ? [e.target.value] : [] })}>
          <option value="">{t("search.anyLabel")}</option>
          {names.labels.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <select aria-label={t("field.priority")} value={chosen.priorities[0] ?? ""} onChange={(e) => choose({ priorities: e.target.value ? [e.target.value] : [] })}>
          <option value="">{t("search.anyPriority")}</option>
          {names.priorities.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        {asks && <SaveView scoped onSave={(name) => onSaveView(viewOfSearch(uid(), name, typed.words, filter))} />}
      </div>
      {asks && (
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
