// The smaller parts of the card window (CardModal.tsx).
import { useRef, useState } from "react";
import type { Board, Card, Claim } from "../types";
import { formatDateTime } from "../lib/utils";
import { t } from "../lib/i18n";
import { type ActivityProps } from "./ActivitySection";
import { claimLabel } from "../lib/claim";
import { formatSize } from "../lib/attachments";
import { datesOf, formatDuration, staysOf, timeByColumn } from "../lib/timeline";
import { useCopy } from "../lib/useCopy";

/** Who works on the card, and the button to take or release it. */
export function CardClaim({ claim, onTake, onRelease }: { claim?: Claim | null; onTake: () => void; onRelease: () => void }) {
  return (
    <>
      <h4>{t("field.claimedBy")}</h4>
      <div className="claim-row">
        {claim ? (
          <span className="claim-who" title={t("claim.since", { date: formatDateTime(claim.at) })}>
            👤 {claimLabel(claim)}
          </span>
        ) : (
          <span className="muted">{t("claim.nobody")}</span>
        )}
        {claim ? (
          <button className="btn-ghost small" onClick={onRelease} title={t("claim.releaseTitle")}>
            {t("claim.release")}
          </button>
        ) : (
          <button className="btn-ghost small" onClick={onTake} title={t("claim.takeTitle")}>
            {t("claim.take")}
          </button>
        )}
      </div>
    </>
  );
}

/** The buttons that copy a card, and that move it to another board. */
export function CardTransfer({
  boards,
  onDuplicate,
  onMove,
}: {
  /** The boards it can go to. */
  boards: Board[];
  onDuplicate: () => void;
  onMove: (boardId: string, columnId: string) => Promise<void>;
}) {
  const [moving, setMoving] = useState(false);
  const [moveTo, setMoveTo] = useState<{ boardId: string; columnId: string } | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const targetBoard = boards.find((b) => b.id === moveTo?.boardId);
  const pickBoard = (boardId: string) => {
    const b = boards.find((x) => x.id === boardId);
    setMoveTo(b ? { boardId: b.id, columnId: b.columns[0]?.id ?? "" } : null);
  };
  const doMove = async () => {
    if (!moveTo?.columnId) return;
    setMoveError(null);
    try {
      await onMove(moveTo.boardId, moveTo.columnId);
    } catch (e) {
      setMoveError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="transfer">
      <button
        className="btn-ghost full"
        title={t("transfer.duplicateTitle")}
        onClick={onDuplicate}
      >
        {t("transfer.duplicate")}
      </button>
      {boards.length > 0 && (
        <button className="btn-ghost full" onClick={() => (setMoving((m) => !m), pickBoard(boards[0].id))}>
          {t("transfer.move")}
        </button>
      )}
      {moving && moveTo && (
        <div className="transfer-form">
          <label>
            {t("transfer.board")}
            <select value={moveTo.boardId} onChange={(e) => pickBoard(e.target.value)}>
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("transfer.column")}
            <select value={moveTo.columnId} onChange={(e) => setMoveTo({ ...moveTo, columnId: e.target.value })}>
              {targetBoard?.columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <p className="hint">{t("transfer.hint")}</p>
          {moveError && <div className="error-box">{moveError}</div>}
          <button className="btn-primary small" onClick={doMove} disabled={!moveTo.columnId}>
            {t("transfer.go")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The files of a card not saved yet: listed, attached once it is (TOD-105). */
export function NewFiles({ files, error, onAdd, onRemove }: { files: File[]; error: string | null; onAdd: (files: File[]) => void; onRemove: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <h4>
        {t("field.attachments")} {files.length > 0 && <span className="muted">{files.length}</span>}
        <button className="link" onClick={() => input.current?.click()} title={t("attach.addTitle")}>
          {t("attach.add")}
        </button>
      </h4>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          onAdd([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      {error && <div className="error-box">{error}</div>}
      {files.length === 0 ? (
        <div className="attach-empty muted">{t("attach.empty")}</div>
      ) : (
        <>
          <ul className="attachments">
            {files.map((f, i) => (
              <li key={i} className="attachment">
                <span className="attach-icon">📄</span>
                <span className="attach-name">{f.name || t("attach.pasted")}</span>
                <span className="attach-size muted">{formatSize(f.size)}</span>
                <button className="icon-btn" onClick={() => onRemove(f)} title={t("attach.remove")}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">{t("cardModal.attachWhenSaved")}</p>
        </>
      )}
    </>
  );
}

/** The card's short id; a click copies it, to paste in a commit, a merge request or another ticket. */
export function CopyRef({ value }: { value: string }) {
  const { copied, copy: copyValue } = useCopy();
  const copy = () => copyValue(value);
  return (
    <button className="card-ref-chip" onClick={copy} title={t("card.copyRef")}>
      {copied ? `✓ ${t("card.copied")}` : value}
    </button>
  );
}

/** Start and end dates and time per column, read from the card's history. */
export function Tracking({ card, board, history }: { card: Card; board: Board; history: ActivityProps["history"] }) {
  const stays = staysOf(card, board, history);
  const { started, finished } = datesOf(card, board, stays);
  const times = timeByColumn(card, stays);
  const current = stays[stays.length - 1];
  return (
    <div className="tracking">
      <h4>{t("tracking.title")}</h4>
      <div>
        {started ? t("tracking.started", { date: formatDateTime(started) }) : <span className="muted">{t("tracking.notStarted")}</span>}
      </div>
      {finished && (
        <div>
          {t("tracking.finished", { date: formatDateTime(finished) })}
          <span className="muted"> · {t("tracking.took", { time: formatDuration(Date.parse(finished) - Date.parse(started ?? card.createdAt)) })}</span>
        </div>
      )}
      {times.length > 0 && (
        <ul className="time-columns" title={t("tracking.timeTitle")}>
          {times.map(({ column, ms }) => (
            <li key={column} className={column === current?.column && !current.guessed && !card.archivedAt ? "now" : ""}>
              <span>{column}</span>
              <span>{formatDuration(ms)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
