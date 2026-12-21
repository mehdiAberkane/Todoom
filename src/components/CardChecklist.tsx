import { useState } from "react";
import type { Card } from "../types";
import { uid } from "../lib/utils";
import { t } from "../lib/i18n";
import { CharCount } from "./ui";
import { LIMITS } from "../lib/validate";
import { checklistDone, isFinished, type Located } from "../lib/links";
import { refOf } from "../lib/shortid";

/** The checklist of a card being edited: its progress, its items, and one to add. */
export function CardChecklist({
  draft,
  index,
  onChange,
  onOpen,
  onItemToCard,
}: {
  draft: Card;
  /** Every card, for the items turned into one. */
  index: Map<string, Located> | null;
  onChange: (checklist: Card["checklist"]) => void;
  onOpen: (boardId: string, cardId: string) => void;
  /** Makes a card of an item, where that can be done. */
  onItemToCard?: (id: string, text: string) => void;
}) {
  const [newItem, setNewItem] = useState("");
  const addItem = () => {
    const text = newItem.trim();
    if (!text) return;
    onChange([...draft.checklist, { id: uid(), text, done: false }]);
    setNewItem("");
  };

  const updateItem = (id: string, patch: { text?: string; done?: boolean; cardId?: string }) =>
    onChange(draft.checklist.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  const done = index ? checklistDone(draft, index) : draft.checklist.filter((i) => i.done).length;
  const total = draft.checklist.length;

  return (
    <>
      <h4>
        {t("field.checklist")} {total > 0 && <span className="muted">{done}/{total}</span>}
      </h4>
      {total > 0 && (
        <div className="progress">
          <div className="progress-bar" style={{ width: `${(done / total) * 100}%` }} />
        </div>
      )}
      <ul className="checklist">
        {draft.checklist.map((item) => {
          // An item turned into a card follows that card: ticked once it is finished.
          const linked = item.cardId ? index?.get(item.cardId) : undefined;
          const done = linked ? isFinished(linked.card, linked.board) : item.done;
          return (
          <li key={item.id} className={done ? "done" : ""}>
            <input aria-label={item.text || t("field.checklist")}
              type="checkbox"
              checked={done}
              disabled={!!item.cardId}
              onChange={(e) => updateItem(item.id, { done: e.target.checked })}
            />
            <input aria-label={t("cardModal.itemText")} className="check-text" value={item.text} onChange={(e) => updateItem(item.id, { text: e.target.value })} />
            <CharCount value={item.text} max={LIMITS.itemText} />
            {item.cardId ? (
              linked ? (
                <button className="link item-card" onClick={() => onOpen(linked.board.id, linked.card.id)} title={t("checklist.open")}>
                  {refOf(linked.board, linked.card) ?? "↗"} · {linked.board.columns.find((c) => c.id === linked.card.columnId)?.name ?? "—"}
                </button>
              ) : (
                <span className="muted item-card">{t("checklist.cardGone")}</span>
              )
            ) : (
              onItemToCard &&
              item.text.trim() && (
                <button className="icon-btn" title={t("checklist.toCard")} onClick={() => onItemToCard(item.id, item.text.trim())}>
                  ↗
                </button>
              )
            )}
            <button
              className="icon-btn"
              title={t("cardModal.remove")}
              onClick={() => onChange(draft.checklist.filter((i) => i.id !== item.id))}
            >
              ✕
            </button>
          </li>
          );
        })}
      </ul>
      <div className="check-add">
        <input aria-label={t("cardModal.addItem")}
          placeholder={t("cardModal.addItem")}
          value={newItem}
          onChange={(e) => setNewItem(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addItem()}
        />
        <CharCount value={newItem} max={LIMITS.itemText} />
      </div>
    </>
  );
}
