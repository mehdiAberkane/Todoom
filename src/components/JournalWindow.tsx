import { useEffect, useMemo, useState } from "react";
import type { Board, Card } from "../types";
import { cardCopies, cardOfPath, markJournalSeen, takeBack, type CardCopy, type JournalEntry, type JournalField } from "../lib/conflictJournal";
import { EDITABLE, type Field } from "../lib/merge";
import { backend } from "../lib/backend";
import { formatDateTime } from "../lib/utils";
import { t, tn } from "../lib/i18n";
import { describe, fieldLabel } from "./CardConflict";
import { Modal } from "./ui";

interface Props {
  journal: JournalEntry[];
  boards: Board[];
  cards: Record<string, Card[]>;
  /** Puts a value set aside back on its card; false when it can't be. */
  onTakeBack: (boardId: string, cardId: string, field: JournalField) => boolean;
  onClear: () => void;
  onOpenCard: (boardId: string, cardId: string) => void;
  onClose: () => void;
}

const brief = (v: unknown): string => {
  if (v === undefined || v === null || v === "") return t("describe.none");
  if (typeof v === "string") return v.length > 80 ? `${v.slice(0, 80)}…` : v;
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const named = o.text ?? o.name ?? o.title ?? o.cardId;
    if (typeof named === "string") return brief(named);
  }
  const json = JSON.stringify(v);
  return json.length > 80 ? `${json.slice(0, 80)}…` : json;
};

/**
 * What Todoom settled on its own when two writes crossed (TOD-268): the fields where ours
 * was kept, with the value set aside, the undos refused, and the Drive conflict copies of
 * cards put away. A value of a card can be taken back.
 */
export function JournalWindow({ journal, boards, cards, onTakeBack, onClear, onOpenCard, onClose }: Props) {
  const [files, setFiles] = useState<Awaited<ReturnType<typeof backend.readConflicts>> | null>(null);
  const [taken, setTaken] = useState<Set<string>>(new Set());
  useEffect(() => {
    markJournalSeen();
    let gone = false;
    backend
      .readConflicts()
      .then((f) => !gone && setFiles(f))
      .catch(() => !gone && setFiles([]));
    return () => {
      gone = true;
    };
  }, []);
  const cardOf = (boardId: string, cardId: string) => (cards[boardId] ?? []).find((c) => c.id === cardId);
  const copies = useMemo(() => (files ? cardCopies(files, (b, c) => (cards[b] ?? []).find((x) => x.id === c)) : []), [files, cards]);

  /** A value as the card window would say it, else in short. */
  const shown = (boardId: string, cardId: string, f: JournalField, value: unknown) => {
    const card = cardOf(boardId, cardId);
    const board = boards.find((b) => b.id === boardId);
    if (f.item === undefined && card && board && takeBack(card, f)) return describe(f.field as Field, { ...card, [f.field]: value ?? null } as Card, board);
    return brief(value);
  };

  const fieldList = (id: string, boardId: string | undefined, cardId: string | undefined, fields: JournalField[], mineLabel: string) => (
    <ul className="journal-fields">
      {fields.map((f, i) => {
        const key = `${id}:${i}`;
        const card = boardId && cardId ? cardOf(boardId, cardId) : undefined;
        const can = !!card && !!takeBack(card, f) && !taken.has(key);
        const label = ((EDITABLE as readonly string[]).includes(f.field) ? fieldLabel(f.field as Field) : f.field) + (f.item ? ` (${f.item})` : "");
        return (
          <li key={key}>
            <strong>{label}</strong>
            <span>
              {mineLabel} : {boardId && cardId ? shown(boardId, cardId, f, f.mine) : brief(f.mine)}
            </span>
            <span className="muted">
              {t("journal.other")} : {boardId && cardId ? shown(boardId, cardId, f, f.other) : brief(f.other)}
            </span>
            {taken.has(key) ? (
              <span className="link-done">✓ {t("journal.taken")}</span>
            ) : (
              can && (
                <button className="btn-ghost small" onClick={() => onTakeBack(boardId!, cardId!, f) && setTaken((s) => new Set(s).add(key))} title={t("journal.takeBackTitle")}>
                  {t("journal.takeBack")}
                </button>
              )
            )}
          </li>
        );
      })}
    </ul>
  );

  const head = (at: string, name: string, boardId: string | undefined, cardId: string | undefined, what: string) => (
    <div className="journal-head">
      <span className="muted">{formatDateTime(at)}</span>
      {boardId && cardId && cardOf(boardId, cardId) ? (
        <button className="link-target" onClick={() => onOpenCard(boardId, cardId)}>
          {name}
        </button>
      ) : (
        <strong>{name}</strong>
      )}
      <span className="muted">{what}</span>
    </div>
  );

  return (
    <Modal onClose={onClose} className="journal-modal">
      <div className="modal-head">
        <h3>{t("journal.title")}</h3>
        <button className="icon-btn" onClick={onClose} title={t("common.closeEsc")}>
          ✕
        </button>
      </div>
      <p className="muted">{t("journal.intro")}</p>

      <h4>{t("journal.settled")}</h4>
      {journal.length === 0 ? (
        <p className="muted">{t("journal.empty")}</p>
      ) : (
        <ul className="journal-list">
          {journal.map((e) => {
            const at = cardOfPath(e.path);
            return (
              <li key={e.id}>
                {head(e.at, e.name, at?.boardId, at?.cardId, e.kind === "undo" ? tn("journal.undo", e.n ?? 0) : t("journal.decided"))}
                {e.fields.length > 0 && fieldList(e.id, at?.boardId, at?.cardId, e.fields, t("journal.kept"))}
              </li>
            );
          })}
        </ul>
      )}

      <h4>{t("journal.copies")}</h4>
      {files === null ? (
        <p className="muted">{t("journal.loading")}</p>
      ) : copies.length === 0 ? (
        <p className="muted">{t("journal.noCopies")}</p>
      ) : (
        <ul className="journal-list">
          {copies.map((c: CardCopy) => (
            <li key={c.path}>
              {head(c.at, c.title, c.boardId, c.cardId, t("journal.copy"))}
              {fieldList(c.path, c.boardId, c.cardId, c.fields, t("journal.now"))}
            </li>
          ))}
        </ul>
      )}

      <div className="modal-actions">
        {journal.length > 0 && (
          <button className="btn-ghost" onClick={onClear}>
            {t("journal.clear")}
          </button>
        )}
      </div>
    </Modal>
  );
}
