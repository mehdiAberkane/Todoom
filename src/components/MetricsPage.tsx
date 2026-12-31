import { useMemo, useState } from "react";
import type { Board, BoardCategory, Card, HistoryEvent } from "../types";
import { mergedHistory } from "../lib/activity";
import { boardMetrics, columnAverages, combined, mean, median, oldest, type OpenCard } from "../lib/metrics";
import { claimsByAuthor, percent, type Rework, type Share } from "../lib/rework";
import { formatDuration } from "../lib/timeline";
import { refOf } from "../lib/shortid";
import { formatDue, toISODate } from "../lib/utils";
import { estimateGap, estimateGapByLabel, timeCsv, timeFileName } from "../lib/timeTracking";
import { backend } from "../lib/backend";
import { getLang, locale, t, tn } from "../lib/i18n";
import { Donut, HBars, WeekBars } from "./Charts";

interface Props {
  boards: Board[];
  cards: Record<string, Card[]>;
  history: Record<string, Record<string, HistoryEvent[]>>;
  /** "all", the id of one board, or "category:<id>" for the boards of a category (TOD-203). */
  scope: string;
  categories?: BoardCategory[];
  onScope: (scope: string) => void;
  onOpenCard: (boardId: string, cardId: string) => void;
}

/** Figures for one board, or for every board: what is open, what got done, how long it takes. */
export function MetricsPage({ boards, cards, history, scope, categories = [], onScope, onOpenCard }: Props) {
  const category = categories.find((c) => scope === `category:${c.id}`);
  // A single board: only its own figures are worked out (TOD-252).
  const shown = useMemo(() => {
    if (category) return boards.filter((b) => b.category === category.id);
    const single = boards.filter((b) => b.id === scope);
    return single.length ? single : boards;
  }, [boards, category, scope]);
  const all = useMemo(
    () => shown.map((b) => boardMetrics(b, cards[b.id] ?? [], (id) => mergedHistory(history[id]))),
    [shown, cards, history],
  );
  const one = all.find((m) => m.board.id === scope);
  const sum = useMemo(() => combined(one ? [one] : all), [one, all]);
  const avg = mean(sum.cycleTimes);
  const mid = median(sum.cycleTimes);
  const thisWeek = sum.weekly[sum.weekly.length - 1]?.count ?? 0;
  const lastWeeks = sum.weekly.reduce((n, w) => n + w.count, 0);

  return (
    <div className="metrics">
      <header className="metrics-head">
        <h1>{t("metrics.title")}</h1>
        <select aria-label={t("metrics.scope")} className="settings-select" value={one || category ? scope : "all"} onChange={(e) => onScope(e.target.value)}>
          <option value="all">{t("metrics.allBoards")}</option>
          {categories.length > 0 && (
            <optgroup label={t("metrics.categories")}>
              {categories.map((c) => (
                <option key={c.id} value={`category:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label={t("metrics.boards")}>
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </optgroup>
        </select>
      </header>

      <div className="stat-tiles">
        <Tile label={t("metrics.open")} value={String(sum.open)} />
        <Tile label={t("metrics.overdue")} value={String(sum.overdue)} warn={sum.overdue > 0} />
        <Tile label={t("metrics.doneThisWeek")} value={String(thisWeek)} sub={t("metrics.doneWeeks", { n: lastWeeks })} />
        <Tile
          label={t("metrics.cycle")}
          value={avg === null ? "—" : formatDuration(avg)}
          sub={mid === null ? t("metrics.cycleNone") : t("metrics.cycleSub", { median: formatDuration(mid), n: sum.cycleTimes.length })}
          title={t("metrics.cycleTitle")}
        />
      </div>

      <div className="metrics-grid">
        {one ? (
          <section className="metrics-panel">
            <h2>{t("metrics.byColumn")}</h2>
            <Donut
              caption={tn("metrics.cardsWord", one.byColumn.reduce((n, c) => n + c.count, 0))}
              total={one.byColumn.reduce((n, c) => n + c.count, 0)}
              slices={one.byColumn.map((c, i) => ({ key: c.column.id, label: c.column.name, value: c.count, slot: i }))}
            />
          </section>
        ) : (
          <section className="metrics-panel">
            <h2>{t("metrics.openByBoard")}</h2>
            <HBars
              rows={all.map((m) => ({
                key: m.board.id,
                label: m.board.name,
                value: m.open,
                text: String(m.open),
                tip: t("metrics.openByBoardTip", { board: m.board.name, n: m.open, overdue: m.overdue }),
                onClick: () => onScope(m.board.id),
              }))}
            />
          </section>
        )}

        <section className="metrics-panel">
          <h2>{t("metrics.weekly")}</h2>
          <WeekBars
            weeks={sum.weekly}
            label={(w) => formatDue(w).replace(/\.$/, "")}
            tip={(w, n) => t("metrics.weeklyTip", { week: formatDue(w), n })}
          />
        </section>

        <ReworkPanel sum={sum} byLabel={one ? one.rework.byLabel : []} />

        <TimePanel boards={shown} cards={cards} one={!!one} />

        {one && (
          <section className="metrics-panel">
            <h2>{t("metrics.columnTime")}</h2>
            <p className="hint">{t("metrics.columnTimeHint")}</p>
            {columnAverages(one.board, one.columnTime).length ? (
              <HBars
                rows={columnAverages(one.board, one.columnTime).map((c) => ({
                  key: c.column,
                  label: c.column,
                  value: c.ms,
                  text: formatDuration(c.ms),
                  tip: tn("metrics.columnTimeTip", c.cards, { column: c.column }),
                }))}
              />
            ) : (
              <p className="muted">{t("metrics.noHistory")}</p>
            )}
          </section>
        )}

        {!one && (
          <section className="metrics-panel wide">
            <h2>{t("metrics.perBoard")}</h2>
            <table className="metrics-table">
              <thead>
                <tr>
                  <th>{t("metrics.board")}</th>
                  <th title={t("metrics.totalTitle")}>{t("metrics.total")}</th>
                  <th>{t("metrics.open")}</th>
                  <th>{t("metrics.overdue")}</th>
                  <th>{t("metrics.done8")}</th>
                  <th>{t("metrics.cycle")}</th>
                  <th title={t("rework.hint")}>{t("rework.returned8")}</th>
                  <th title={t("rework.claimHint")}>{t("rework.claim")}</th>
                </tr>
              </thead>
              <tbody>
                {all.map((m) => {
                  const a = mean(m.cycleTimes);
                  return (
                    <tr key={m.board.id} className="clickable">
                      <td>
                        <button className="row-open" onClick={() => onScope(m.board.id)}>
                          {m.board.name}
                        </button>
                      </td>
                      <td>{m.total}</td>
                      <td>{m.open}</td>
                      <td className={m.overdue ? "warn" : ""}>{m.overdue}</td>
                      <td>{m.weekly.reduce((n, w) => n + w.count, 0)}</td>
                      <td>{a === null ? "—" : formatDuration(a)}</td>
                      <td>{shareText(m.rework)}</td>
                      <td>{medianText(m.rework.claims.map((c) => c.ms))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        )}

        <section className="metrics-panel wide">
          <h2>{t("metrics.oldest")}</h2>
          <OldestList cards={oldest(sum.openCards)} showBoard={!one} onOpen={onOpenCard} />
        </section>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, warn, title }: { label: string; value: string; sub?: string; warn?: boolean; title?: string }) {
  return (
    <div className="stat-tile" title={title}>
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${warn ? "warn" : ""}`}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

const shareText = (s: Share) => (s.reviewed ? t("rework.share", { returned: s.returned, reviewed: s.reviewed, percent: percent(s)! }) : "—");
const medianText = (times: number[]) => {
  const mid = median(times);
  return mid === null ? "—" : formatDuration(mid);
};

/** Work sent back from review, and how long cards stay claimed, over 8 weeks (TOD-335). */
function ReworkPanel({ sum, byLabel }: { sum: ReturnType<typeof combined>; byLabel: Rework["byLabel"] }) {
  return (
    <section className="metrics-panel">
      <h2>{t("rework.title")}</h2>
      <p className="hint">{t("rework.hint")}</p>
      <p>{sum.reviewed ? tn("rework.sum", sum.returned, { share: shareText(sum) }) : t("rework.none")}</p>
      {byLabel.length > 0 && (
        <ul className="time-gaps">
          {byLabel.map(({ label, ...share }) => (
            <li key={label.id}>
              <span className="filter-chip" style={{ "--chip": label.color } as React.CSSProperties}>
                {label.name}
              </span>{" "}
              {shareText(share)}
            </li>
          ))}
        </ul>
      )}
      <h3 title={t("rework.claimHint")}>{t("rework.claim")}</h3>
      {sum.claims.length ? (
        <table className="metrics-table">
          <thead>
            <tr>
              <th>{t("rework.by")}</th>
              <th>{t("rework.claims")}</th>
              <th>{t("rework.median")}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{t("rework.everyone")}</td>
              <td>{sum.claims.length}</td>
              <td>{medianText(sum.claims.map((c) => c.ms))}</td>
            </tr>
            {claimsByAuthor(sum.claims).map(({ by, times }) => (
              <tr key={by}>
                <td>{by}</td>
                <td>{times.length}</td>
                <td>{medianText(times)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t("rework.claimNone")}</p>
      )}
    </section>
  );
}

function OldestList({ cards, showBoard, onOpen }: { cards: OpenCard[]; showBoard: boolean; onOpen: (boardId: string, cardId: string) => void }) {
  if (!cards.length) return <p className="muted">{t("metrics.nothingOpen")}</p>;
  const now = Date.now();
  return (
    <ul className="oldest-list">
      {cards.map(({ card, board, since }) => {
        const ref = refOf(board, card);
        const column = board.columns.find((c) => c.id === card.columnId)?.name;
        return (
          <li key={card.id}>
            {ref && <span className="card-ref">{ref}</span>}
            <button className="oldest-title row-open" onClick={() => onOpen(board.id, card.id)}>
              {card.title}
            </button>
            <span className="muted">
              {showBoard ? `${board.name} · ` : ""}
              {column}
            </span>
            <span className="oldest-age">{formatDuration(now - Date.parse(since))}</span>
          </li>
        );
      })}
    </ul>
  );
}

const gapText = (gap: { hours: number; cards: number }) =>
  t("metrics.gapValue", { sign: gap.hours > 0 ? "+" : "", hours: gap.hours.toLocaleString(locale()), n: gap.cards });

/**
 * Time worked against the estimates (TOD-267): the average gap per board, and per label
 * for one board; and the time of a period as CSV, for a report or an invoice.
 */
function TimePanel({ boards, cards, one }: { boards: Board[]; cards: Record<string, Card[]>; one: boolean }) {
  const today = new Date();
  const [from, setFrom] = useState(() => toISODate(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(() => toISODate(today));
  const [said, setSaid] = useState<string | null>(null);
  const gaps = useMemo(() => {
    const now = Date.now();
    return boards.flatMap((b) => {
      const gap = estimateGap(cards[b.id] ?? [], now);
      return gap ? [{ board: b, gap }] : [];
    });
  }, [boards, cards]);
  const byLabel = useMemo(() => (one && boards[0] ? estimateGapByLabel(boards[0], cards[boards[0].id] ?? []) : []), [one, boards, cards]);
  const exportTime = async () => {
    const csv = timeCsv(boards.map((b) => ({ board: b, cards: cards[b.id] ?? [] })), from, to, getLang() === "fr" ? ";" : ",");
    try {
      if (await backend.saveExport(timeFileName(from, to), csv)) setSaid(t("export.saved"));
    } catch (e) {
      setSaid(t("export.failed", { error: String(e) }));
    }
  };

  return (
    <section className="metrics-panel">
      <h2>{t("metrics.gap")}</h2>
      <p className="hint">{t("metrics.gapHint")}</p>
      {gaps.length ? (
        <ul className="time-gaps">
          {gaps.map(({ board, gap }) => (
            <li key={board.id}>
              {!one && <strong>{board.name} : </strong>}
              {gapText(gap)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t("metrics.gapNone")}</p>
      )}
      {byLabel.length > 0 && (
        <>
          <h3>{t("metrics.gapLabel")}</h3>
          <ul className="time-gaps">
            {byLabel.map(({ label, ...gap }) => (
              <li key={label.id}>
                <span className="filter-chip" style={{ "--chip": label.color } as React.CSSProperties}>
                  {label.name}
                </span>{" "}
                {gapText(gap)}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 title={t("time.exportTitle")}>{t("time.export")}</h3>
      <div className="card-time-row">
        <label>
          {t("time.from")} <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label>
          {t("time.to")} <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        <button className="btn-ghost small" onClick={exportTime} title={t("time.exportTitle")}>
          {t("time.exportGo")}
        </button>
        {said && <span className="muted">{said}</span>}
      </div>
    </section>
  );
}

