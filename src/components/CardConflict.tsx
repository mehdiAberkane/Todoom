import { useState } from "react";
import type { Board, Card } from "../types";
import { formatDateTime, formatDue } from "../lib/utils";
import { type Field } from "../lib/merge";
import { t } from "../lib/i18n";
import { priorityOf } from "../lib/priority";
import { Modal } from "./ui";

export const fieldLabel = (f: Field) => t(`field.${f}`);

/** Which version to keep, field by field, of a card changed here and elsewhere. */
export function CardConflict({
  fields,
  archive,
  mine,
  theirs,
  board,
  onBack,
  onKeep,
}: {
  fields: Field[];
  /** The card is archived once saved. */
  archive: boolean;
  mine: Card;
  theirs: Card;
  board: Board;
  onBack: () => void;
  /** The fields to take as they are elsewhere. */
  onKeep: (theirs: ReadonlySet<Field>) => void;
}) {
  const [keepTheirs, setKeepTheirs] = useState<Set<Field>>(new Set());
  const choose = (f: Field, ofTheirs: boolean) =>
    setKeepTheirs((s) => {
      const next = new Set(s);
      if (ofTheirs) next.add(f);
      else next.delete(f);
      return next;
    });
  return (
    <Modal onClose={onBack} className="conflict-modal">
      <div className="modal-head">
        <h3>{t("conflict.title")}</h3>
      </div>
      <p className="muted">{t("conflict.intro")}</p>
      {fields.map((f) => (
        <div key={f} className="conflict">
          <h4>{fieldLabel(f)}</h4>
          <label className={!keepTheirs.has(f) ? "on" : ""}>
            <input type="radio" checked={!keepTheirs.has(f)} onChange={() => choose(f, false)} />
            <span className="conflict-who">{t("conflict.mine")}</span>
            <span className="conflict-value">{describe(f, mine, board)}</span>
          </label>
          <label className={keepTheirs.has(f) ? "on" : ""}>
            <input type="radio" checked={keepTheirs.has(f)} onChange={() => choose(f, true)} />
            <span className="conflict-who">{t("conflict.theirs")}</span>
            <span className="conflict-value">{describe(f, theirs, board)}</span>
          </label>
        </div>
      ))}
      <div className="conflict-actions">
        <button className="btn-ghost" onClick={onBack}>
          {t("conflict.back")}
        </button>
        <button className="btn-primary" onClick={() => onKeep(keepTheirs)}>
          {archive ? t("conflict.saveArchive") : t("conflict.save")}
        </button>
      </div>
    </Modal>
  );
}

/** One-line, human-readable value of a field, for the conflict choice. */
export function describe(field: Field, card: Card, board: Board): string {
  switch (field) {
    case "columnId":
      return board.columns.find((c) => c.id === card.columnId)?.name ?? t("describe.deletedColumn");
    case "labels":
      return card.labels.map((id) => board.labels.find((l) => l.id === id)?.name).filter(Boolean).join(", ") || t("describe.none");
    case "due":
      return card.due ? formatDue(card.due) : t("describe.none");
    case "start":
      return card.start ? formatDue(card.start) : t("describe.none");
    case "estimate":
      return card.estimate ? t("card.estimate", { n: card.estimate }) : t("describe.none");
    case "remindAt":
      return card.remindAt ? formatDateTime(card.remindAt) : t("describe.none");
    case "priority":
      return priorityOf(board, card)?.name ?? t("describe.none");
    case "branch":
      return card.branch ?? t("describe.none");
    case "color":
      return card.color ?? t("describe.none");
    case "repeat":
      return card.repeat ? t(`repeat.${card.repeat.every}`) : t("repeat.never");
    case "mergeRequest":
      return card.mergeRequest ? `${card.mergeRequest.url} (${t(`mr.${card.mergeRequest.state}`)})` : t("describe.none");
    case "checklist": {
      const done = card.checklist.filter((i) => i.done).length;
      return t("describe.checklist", { n: card.checklist.length, done, items: card.checklist.map((i) => i.text).join(" · ") });
    }
    default: {
      const text = card[field].trim();
      return text ? (text.length > 280 ? `${text.slice(0, 280)}…` : text) : t("describe.empty");
    }
  }
}
