import { useState } from "react";
import type { Data } from "../lib/loadFolder";
import type { Card } from "../types";
import { backend } from "../lib/backend";
import { cardProblem } from "../lib/validate";
import { diagnose, differences, findingText, FOLLOWERS, withCopy, type Finding, type Follower } from "../lib/doctor";
import { refOf } from "../lib/shortid";
import { t } from "../lib/i18n";
import { formatDateTime } from "../lib/utils";

/** A conflict copy put away by the app, the command or the agent, and when. */
interface Copy {
  path: string;
  card: Card;
  at: string | null;
}

/** « Folder health » (TOD-162): what is wrong in the data folder, and the conflict copies to compare. */
export function HealthSection({ data, onSave }: { data: Data; onSave: (card: Card) => void }) {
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

  return (
    <section className="settings-section">
      <h2>{t("health.title")}</h2>
      <p className="muted">{t("health.intro")}</p>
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
