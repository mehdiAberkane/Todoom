import type { Board, Card } from "../types";
import { DRAW_BOUND_MS, formatBytes, LISTING_BOUND_MS, mostDone, RECEIVE_BOUND_MS, receiveMs, SIZE_BOUND, sizeAgo, type LoadStats } from "../lib/loadStats";
import { formatDateTime } from "../lib/utils";
import { locale, t } from "../lib/i18n";

/** A figure checked against a bound of TOD-114: ✓ under it, ⚠ over. */
function Bound({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <span className={ok ? "bound-ok" : "check-failed"}>{ok ? "✓" : "⚠"} {children}</span>;
}

/**
 * The last load of the folder, in « Santé du dossier » (TOD-262): times on the disk side
 * and in the page, the size sent, by board and as it grows, with TOD-114's bounds.
 */
export function LoadFigures({ stats, boards, cards }: { stats: LoadStats | null; boards: Board[]; cards: Record<string, Card[]> }) {
  if (!stats) return <p className="muted">{t("load.statsNone")}</p>;
  const lang = locale();
  const name = (id: string) => (id ? (boards.find((b) => b.id === id)?.name ?? id) : t("load.statsRoot"));
  const week = sizeAgo(7);
  const month = sizeAgo(30);
  const growth = (then: { bytes: number } | null, key: "load.statsWeek" | "load.statsMonth") =>
    then && <li>{t(key, { size: formatBytes(then.bytes, lang), diff: `${stats.bytes >= then.bytes ? "+" : "−"}${formatBytes(Math.abs(stats.bytes - then.bytes), lang)}` })}</li>;
  const done = mostDone(boards, cards);
  const received = receiveMs(stats);
  return (
    <div className="load-figures">
      <p className="muted">{t("load.statsAt", { date: formatDateTime(stats.at) })}</p>
      <ul className="issues-list">
        <li>
          <Bound ok={stats.bytes <= SIZE_BOUND}>{t("load.statsSize", { files: stats.files.toLocaleString(lang), size: formatBytes(stats.bytes, lang), bound: formatBytes(SIZE_BOUND, lang) })}</Bound>
        </li>
        {stats.drawnMs !== undefined && (
          <li>
            <Bound ok={stats.drawnMs <= DRAW_BOUND_MS}>{t("load.statsDrawn", { ms: stats.drawnMs, bound: DRAW_BOUND_MS })}</Bound>
          </li>
        )}
        <li>{received === null ? t("load.statsReceived", { ms: stats.receivedMs }) : <Bound ok={received <= RECEIVE_BOUND_MS}>{t("load.statsReceivedBound", { ms: received, bound: RECEIVE_BOUND_MS })}</Bound>}</li>
        {stats.server && (
          <li>
            <Bound ok={stats.server.listingMs <= LISTING_BOUND_MS}>{t("load.statsListing", { listed: stats.server.listed.toLocaleString(lang), ms: stats.server.listingMs, bound: LISTING_BOUND_MS })}</Bound>
          </li>
        )}
        {stats.server && (
          <li>
            {t("load.statsServer", { total: stats.server.totalMs, read: stats.server.read, cached: stats.server.cached })}
          </li>
        )}
        {growth(week, "load.statsWeek")}
        {growth(month, "load.statsMonth")}
      </ul>
      <h3>{t("load.statsBoards")}</h3>
      <table className="health-diff">
        <tbody>
          {stats.boards.slice(0, 10).map((b) => (
            <tr key={b.id}>
              <th>{name(b.id)}</th>
              <td>{t("load.statsFiles", { n: b.files.toLocaleString(lang) })}</td>
              <td>{formatBytes(b.bytes, lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {done.length > 0 && (
        <p className="muted">
          {t("load.statsDone")} {done.map((d) => `${d.board.name} (${d.done})`).join(", ")}
        </p>
      )}
    </div>
  );
}
