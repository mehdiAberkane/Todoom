import { useState } from "react";
import type { Board } from "../types";
import { LIMITS } from "../lib/validate";
import { takeColumn } from "../lib/links";
import { prioritiesOf } from "../lib/priority";
import { t, tn } from "../lib/i18n";

export interface BulkActions {
  move: (columnId: string) => void;
  /** Above the cards to take; absent when the board has no such column. */
  toTop?: () => void;
  /** Gives them up, with this reason as a comment on each; absent without an « abandoned » column. */
  giveUp?: (reason: string) => void;
  moveToBoard: (boardId: string) => void;
  addLabel: (labelId: string) => void;
  removeLabel: (labelId: string) => void;
  setPriority: (priorityId: string | null) => void;
  archive: () => void;
  clear: () => void;
}

/** Shown while cards are selected: what can be done to all of them at once. */
export function BulkBar({ board, boards, count, actions }: { board: Board; boards: Board[]; count: number; actions: BulkActions }) {
  // The reason being written, null while it isn't asked for.
  const [reason, setReason] = useState<string | null>(null);
  // Each list is an action: picking an entry runs it, and the list goes back to its title.
  const pick = (run: (value: string) => void) => (e: React.ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value;
    e.target.value = "";
    if (value) run(value);
  };

  if (reason !== null && actions.giveUp)
    return (
      <form
        className="bulk-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return;
          actions.giveUp!(reason.trim());
          setReason(null);
        }}
      >
        <strong>{tn("bulk.count", count)}</strong>
        <input
          autoFocus
          className="bulk-reason"
          value={reason}
          maxLength={LIMITS.itemText}
          placeholder={t("bulk.reasonHint")}
          aria-label={t("bulk.reason")}
          onChange={(e) => setReason(e.target.value)}
          // Escape leaves the reason, not the selection.
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), e.nativeEvent.stopImmediatePropagation(), setReason(null))}
        />
        <button className="btn-primary" disabled={!reason.trim()}>
          {t("bulk.giveUp")}
        </button>
        <button type="button" className="btn-ghost" onClick={() => setReason(null)}>
          {t("common.cancel")}
        </button>
      </form>
    );

  return (
    <div className="bulk-bar" role="toolbar" aria-label={t("bulk.title")}>
      <strong title={t("bulk.dragHint")}>{tn("bulk.count", count)}</strong>
      <select defaultValue="" onChange={pick(actions.move)} aria-label={t("bulk.move")}>
        <option value="" disabled>
          {t("bulk.move")}
        </option>
        {board.columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select
        defaultValue=""
        onChange={pick((v) => (v.startsWith("+") ? actions.addLabel(v.slice(1)) : actions.removeLabel(v.slice(1))))}
        aria-label={t("bulk.labels")}
        disabled={!board.labels.length}
      >
        <option value="" disabled>
          {t("bulk.labels")}
        </option>
        <optgroup label={t("bulk.addLabel")}>
          {board.labels.map((l) => (
            <option key={l.id} value={`+${l.id}`}>
              + {l.name}
            </option>
          ))}
        </optgroup>
        <optgroup label={t("bulk.removeLabel")}>
          {board.labels.map((l) => (
            <option key={l.id} value={`-${l.id}`}>
              − {l.name}
            </option>
          ))}
        </optgroup>
      </select>
      <select defaultValue="" onChange={pick((v) => actions.setPriority(v === "none" ? null : v))} aria-label={t("bulk.priority")}>
        <option value="" disabled>
          {t("bulk.priority")}
        </option>
        {prioritiesOf(board).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="none">{t("describe.none")}</option>
      </select>
      {actions.toTop && (
        <button className="btn-ghost" onClick={actions.toTop} title={t("bulk.toTopTitle")}>
          {t("bulk.toTop", { column: takeColumn(board.columns)?.name ?? "" })}
        </button>
      )}
      {actions.giveUp && (
        <button className="btn-ghost" onClick={() => setReason("")} title={t("bulk.giveUpTitle")}>
          {t("bulk.giveUpAsk")}
        </button>
      )}
      {boards.length > 0 && (
        <select defaultValue="" onChange={pick(actions.moveToBoard)} aria-label={t("bulk.toBoard")} title={t("bulk.toBoardTitle")}>
          <option value="" disabled>
            {t("bulk.toBoard")}
          </option>
          {boards.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      )}
      <button className="btn-ghost" onClick={actions.archive} title={t("bulk.archiveTitle")}>
        {t("bulk.archive")}
      </button>
      <button className="icon-btn" onClick={actions.clear} title={t("bulk.clear")}>
        ✕
      </button>
    </div>
  );
}
