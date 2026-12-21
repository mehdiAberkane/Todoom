import { useMemo } from "react";
import type { Board, BoardCategory, Card } from "../types";
import { attention, boardOverview, type BoardOverview } from "../lib/categoryView";
import { projectSummaries } from "../lib/myWorkView";
import type { Located } from "../lib/links";
import type { Release, Review } from "../lib/reviews";
import { refOf } from "../lib/shortid";
import { formatDuration } from "../lib/timeline";
import { formatDue, toISODate } from "../lib/utils";
import { t, tn } from "../lib/i18n";
import { DangerButton, InlineEdit } from "./ui";

interface Props {
  category: BoardCategory;
  /** Every board not in the trash: those of this category are shown, the others can be added. */
  boards: Board[];
  /** The categories, to say where a board to add is now and whether this one can move. */
  categories: BoardCategory[];
  cards: Record<string, Card[]>;
  index: Map<string, Located>;
  reviews: Record<string, Review[]>;
  releases: Record<string, Release | null>;
  onRename: (name: string) => void;
  onMove: (step: -1 | 1) => void;
  onDelete: () => void;
  /** Puts a board in this category (null: takes it out of any). */
  onPlaceBoard: (boardId: string, categoryId: string | null) => void;
  onOpenBoard: (boardId: string) => void;
  onOpenCard: (boardId: string, cardId: string) => void;
  onOpenMetrics: () => void;
}

/**
 * The page of a category of boards (TOD-203): where each of its boards stands, then the
 * cards that ask for a look in them. Its name changes here; deleting it keeps its boards.
 */
export function CategoryPage(props: Props) {
  const { category, boards, categories, cards } = props;
  const today = toISODate(new Date());
  const mine = useMemo(() => boards.filter((b) => b.category === category.id), [boards, category.id]);
  const overviews = useMemo(() => mine.map((b) => boardOverview(b, cards[b.id] ?? [], today)), [mine, cards, today]);
  const summaries = useMemo(() => new Map(projectSummaries(mine, cards, props.reviews, props.releases).map((s) => [s.board.id, s])), [mine, cards, props.reviews, props.releases]);
  const look = useMemo(() => attention(mine, cards, props.index, today), [mine, cards, props.index, today]);
  const left = overviews.reduce((n, o) => n + o.left, 0);
  const others = boards.filter((b) => b.category !== category.id);
  const at = categories.findIndex((c) => c.id === category.id);
  const categoryName = (b: Board) => categories.find((c) => c.id === b.category)?.name;
  const now = Date.now();

  return (
    <div className="category-page">
      <header className="category-page-head">
        <InlineEdit value={category.name} onSave={props.onRename} className="board-title" label={t("ui.categoryName")} />
        <span className="board-stats">
          {tn("category.boards", mine.length)}
          {mine.length > 0 && ` · ${left ? tn("sidebar.workLeft", left) : t("category.allDone")}`}
        </span>
        <div className="category-page-tools">
          <button className="btn-ghost small" onClick={() => props.onMove(-1)} disabled={at <= 0} title={t("category.upTitle")} aria-label={t("category.upTitle")}>
            ↑
          </button>
          <button className="btn-ghost small" onClick={() => props.onMove(1)} disabled={at < 0 || at >= categories.length - 1} title={t("category.downTitle")} aria-label={t("category.downTitle")}>
            ↓
          </button>
          <button className="btn-ghost small" onClick={props.onOpenMetrics} disabled={!mine.length} title={t("category.metricsTitle")}>
            {t("metrics.button")}
          </button>
          <DangerButton onConfirm={props.onDelete} confirmLabel={t("category.deleteQ")} title={t("category.deleteTitle")} className="small">
            {t("category.delete")}
          </DangerButton>
        </div>
      </header>

      <section className="category-section" aria-label={t("category.boardsTitle")}>
        <h2>{t("category.boardsTitle")}</h2>
        {!mine.length && <p className="muted">{t("category.noBoards")}</p>}
        <ul className="category-boards">
          {overviews.map((o) => {
            const s = summaries.get(o.board.id);
            return (
              <li key={o.board.id} className={`category-board ${o.left ? "" : "done"}`}>
                <button className="category-board-open" onClick={() => props.onOpenBoard(o.board.id)} title={t("category.openBoard", { name: o.board.name })}>
                  <span className="category-board-name">
                    {o.board.name}
                    {o.board.key && <span className="board-key">{o.board.key}</span>}
                  </span>
                  <ColumnsBar overview={o} />
                  <span className="category-board-facts">
                    <span>{o.left ? tn("sidebar.workLeft", o.left) : `✓ ${t("sidebar.allDone")}`}</span>
                    {s && s.doing > 0 && <span>{t("myWork.doing", { n: s.doing })}</span>}
                    {s && s.review > 0 && <span className="wait">{t("myWork.review", { n: s.review })}</span>}
                    {s?.prs && s.prs.open > 0 && <span>{tn("myWork.prs", s.prs.open)}</span>}
                    {o.lastChange && <span className="muted">{t("category.changed", { d: formatDuration(Math.max(0, now - Date.parse(o.lastChange))) })}</span>}
                  </span>
                </button>
                <button className="icon-btn" onClick={() => props.onPlaceBoard(o.board.id, null)} title={t("category.removeBoard", { name: o.board.name })} aria-label={t("category.removeBoard", { name: o.board.name })}>
                  ✕
                </button>
              </li>
            );
          })}
        </ul>
        {others.length > 0 && (
          <select className="settings-select category-add" value="" onChange={(e) => e.target.value && props.onPlaceBoard(e.target.value, category.id)} aria-label={t("category.addBoard")}>
            <option value="">{t("category.addBoard")}</option>
            {others.map((b) => (
              <option key={b.id} value={b.id}>
                {categoryName(b) ? t("category.boardIn", { name: b.name, category: categoryName(b)! }) : b.name}
              </option>
            ))}
          </select>
        )}
      </section>

      {mine.length > 0 && (
        <section className="category-section" aria-label={t("category.lookTitle")}>
          <h2>{t("category.lookTitle")}</h2>
          {!look.length && <p className="muted">{t("category.nothingToLook")}</p>}
          <ul className="category-look">
            {look.map(({ board, card, reason }) => (
              <li key={card.id}>
                <button className="category-look-card" onClick={() => props.onOpenCard(board.id, card.id)}>
                  <span className={`look-reason ${reason}`}>{t(`category.reason.${reason}`)}</span>
                  <span className="card-ref">{refOf(board, card)}</span>
                  <span className="category-look-title">{card.title}</span>
                  <span className="muted">
                    {board.name}
                    {reason === "overdue" && card.due && ` · ${formatDue(card.due)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A board's cards column by column, as one bar: each part as wide as its column's share. */
function ColumnsBar({ overview }: { overview: BoardOverview }) {
  const total = overview.columns.reduce((n, c) => n + c.count, 0);
  const title = overview.columns.map((c) => `${c.name} : ${c.count}`).join("\n");
  if (!total) return <span className="columns-bar empty" title={t("category.noCards")} />;
  return (
    <span className="columns-bar" title={title} role="img" aria-label={title.replace(/\n/g, ", ")}>
      {overview.columns
        .filter((c) => c.count > 0)
        .map((c) => (
          <span key={c.id} className={`columns-bar-part ${c.kind}`} style={{ flexGrow: c.count }} />
        ))}
    </span>
  );
}
