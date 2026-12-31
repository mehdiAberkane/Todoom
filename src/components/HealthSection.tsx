import { useState } from "react";
import type { Data } from "../lib/loadFolder";
import type { Board, Card } from "../types";
import { archivingHeavy, DONE_ARCHIVE_DAYS, heavyDoneColumns } from "../lib/autoArchive";
import { backend } from "../lib/backend";
import { cardProblem } from "../lib/validate";
import { diagnose, differences, findingText, FOLLOWERS, withCopy, type Finding, type Follower } from "../lib/doctor";
import { refOf } from "../lib/shortid";
import { t } from "../lib/i18n";
import { backupAlert, type SnapshotHealth } from "../lib/snapshots";
import { backupText } from "../lib/backupText";
import { formatDateTime } from "../lib/utils";
import type { LoadStats } from "../lib/loadStats";
import { LoadFigures } from "./LoadFigures";

/** A conflict copy put away by the app, the command or the agent, and when. */
interface Copy {
  path: string;
  card: Card;
  at: string | null;
}

/** « Folder health » (TOD-162): what is wrong in the data folder, and the conflict copies to compare. */
export function HealthSection({ data, backups, onSave, onSaveBoard, onOpenJournal, loadStats = null }: { data: Data; backups: SnapshotHealth | null; onSave: (card: Card) => void; onSaveBoard: (board: Board) => void; onOpenJournal?: () => void; loadStats?: LoadStats | null }) {
  const [result, setResult] = useState<{ findings: Finding[]; copies: Copy[] } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const check = async () => {
    setMessage(null);
    try {
      const [cold, putAway] = await Promise.all([backend.readArchive(), backend.readConflicts()]);
      const coldIds = new Set(cold.map((f) => f.path.split("/")[3]));
      const followers: Follower[] = FOLLOWERS.flatMap((folder) => Object.keys(data[folder]).map((cardId) => ({ folder, cardId })));
      const copies = putAway.flatMap((f): Copy[] => {
        try {
          const card = JSON.parse(f.content) as Card;
          if (cardProblem(card)) return [];
          const millis = Number(/ (\d{12,})\.json$/.exec(f.path)?.[1]);
          return [{ path: f.path, card: { ...card, boardId: f.path.split("/")[1] }, at: millis ? new Date(millis).toISOString() : null }];
        } catch {
          return [];
        }
      });
      setResult({ findings: diagnose(data, { followers, coldIds }), copies: copies.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")) });
    } catch (e) {
      setMessage({ text: t("health.failed", { error: String(e) }), error: true });
    }
  };

  // Attached files are in no snapshot (too big): said here, not left to be found out.
  const attachments = Object.values(data.attachments).reduce((n, list) => n + list.length, 0);

  const boardOf = (id: string) => data.boards.find((b) => b.id === id);
  const find = (id: string) => Object.values(data.cards).flat().find((c) => c.id === id);
  const names = {
    board: (id: string) => boardOf(id)?.name ?? id,
    card: (id: string) => {
      const card = find(id);
      const board = card && boardOf(card.boardId);
      return card && board ? `${refOf(board, card) ?? ""} « ${card.title} »`.trim() : id;
    },
  };

  // Boards that keep many finished cards and archive none (TOD-246): offered, never done on their own.
  const heavy = heavyDoneColumns(data.boards, (id) => data.cards[id] ?? []);
  const heavyBoards = archivingHeavy(heavy);

  return (
    <section className="settings-section">
      <h2>{t("health.title")}</h2>
      {backups && (
        <p className={backupAlert(backups) ? "check-failed" : "hint"}>
          {backupText(backups)}
          {attachments > 0 && ` ${t("backups.attachments", { n: attachments })}`}
        </p>
      )}
      <p className="muted">{t("health.intro")}</p>
      <h3>{t("load.statsTitle")}</h3>
      <LoadFigures stats={loadStats} boards={data.boards} cards={data.cards} />
      {heavy.length > 0 && (
        <div className="health-heavy">
          <p>{t("health.heavyIntro", { days: DONE_ARCHIVE_DAYS })}</p>
          <ul className="issues-list">
            {heavy.map(({ board, column, count }) => (
              <li key={`${board.id} ${column.id}`}>
                <span>{t("health.heavy", { board: board.name, column: column.name, n: count })}</span>
                <button
                  className="btn-ghost small"
                  onClick={() => {
                    onSaveBoard({ ...board, columns: board.columns.map((c) => (c.id === column.id ? { ...c, archiveAfter: DONE_ARCHIVE_DAYS } : c)) });
                    setMessage({ text: t("health.heavyDone", { board: board.name, days: DONE_ARCHIVE_DAYS }) });
                  }}
                >
                  {t("health.heavyArchive", { days: DONE_ARCHIVE_DAYS })}
                </button>
              </li>
            ))}
          </ul>
          {heavyBoards.length > 1 && (
            <button
              className="btn-ghost small"
              onClick={() => {
                heavyBoards.forEach(onSaveBoard);
                setMessage({ text: t("health.heavyAllDone", { n: heavyBoards.length, days: DONE_ARCHIVE_DAYS }) });
              }}
            >
              {t("health.heavyArchiveAll", { n: heavyBoards.length, days: DONE_ARCHIVE_DAYS })}
            </button>
          )}
        </div>
      )}
      <div className="settings-row">
        <button className="btn-ghost" onClick={check}>
          {t("health.check")}
        </button>
      </div>
      {message && <div className={message.error ? "check-failed" : "muted"}>{message.text}</div>}
      {result && !result.findings.length && <p className="muted">{t("health.ok")}</p>}
      {!!result?.findings.length && (
        <ul className="issues-list">
          {result.findings.map((f, i) => (
            <li key={i}>
              <span>{findingText(f, names)}</span>
            </li>
          ))}
        </ul>
      )}
      {result && (
        <>
          <h3>{t("health.copies")}</h3>
          {onOpenJournal && (
            <button className="btn-ghost small" onClick={onOpenJournal} title={t("journal.buttonTitle")}>
              {t("journal.title")}
            </button>
          )}
          <p className="muted">{t(result.copies.length ? "health.copiesIntro" : "health.noCopies")}</p>
          <ul className="issues-list">
            {result.copies.slice(0, 50).map((copy) => {
              const current = find(copy.card.id);
              const board = current && boardOf(current.boardId);
              const changes = current && board ? differences(copy.card, current, board) : [];
              return (
                <li key={copy.path}>
                  <strong>{names.card(copy.card.id)}</strong>
                  {copy.at && <small className="muted"> {formatDateTime(copy.at)}</small>}
                  {!current ? (
                    <div className="muted">{t("health.gone")}</div>
                  ) : !changes.length ? (
                    <div className="muted">{t("health.same")}</div>
                  ) : (
                    <>
                      <table className="health-diff">
                        <thead>
                          <tr>
                            <th />
                            <th>{t("health.theCopy")}</th>
                            <th>{t("health.theCard")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {changes.map((c) => (
                            <tr key={c.field}>
                              <th>{t(`health.field.${c.field}`)}</th>
                              <td>{c.copy}</td>
                              <td>{c.current}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <button
                        className="btn-ghost"
                        onClick={() => {
                          onSave(withCopy(current, copy.card, board!));
                          setMessage({ text: t("health.taken") });
                        }}
                      >
                        {t("health.take")}
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
