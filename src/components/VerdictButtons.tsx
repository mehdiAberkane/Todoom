import { useEffect, useRef, useState } from "react";
import type { Card } from "../types";
import { LIMITS } from "../lib/validate";
import { t } from "../lib/i18n";

export interface VerdictProps {
  /** Left out when the board has no such column. */
  onAccept?: (card: Card) => void;
  onRedo?: (card: Card, reason: string) => void;
}

/** « Done » and « To do again », at the foot of a card to review (TOD-323); Alt + T and Alt + R. */
export function VerdictButtons({ onAccept, onRedo }: { onAccept?: () => void; onRedo?: (reason: string) => void }) {
  // The reason being written, null while it isn't asked for.
  const [reason, setReason] = useState<string | null>(null);
  const self = useRef<HTMLDivElement>(null);
  const keys = useRef({ accept: onAccept, redo: () => {} });
  keys.current = { accept: onAccept, redo: () => onRedo && setReason((r) => r ?? "") };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // AltGr comes as Ctrl + Alt: that types a character.
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.code !== "KeyT" && e.code !== "KeyR")) return;
      // Another window open over this card keeps the keys.
      const windows = document.querySelectorAll(".modal");
      if (!windows[windows.length - 1]?.contains(self.current)) return;
      e.preventDefault();
      if (e.code === "KeyT") keys.current.accept?.();
      else keys.current.redo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (reason !== null && onRedo) {
    const send = () => reason.trim() && onRedo(reason.trim());
    return (
      <div className="verdict verdict-reason" ref={self}>
        <textarea
          autoFocus
          rows={2}
          value={reason}
          maxLength={LIMITS.itemText}
          aria-label={t("verdict.reason")}
          placeholder={t("verdict.reasonHint")}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
              // Escape leaves the reason, not the card; Ctrl + Enter doesn't save the card without it.
              e.preventDefault();
              e.nativeEvent.stopImmediatePropagation();
              e.stopPropagation();
              if (e.key === "Escape") setReason(null);
              else send();
            }
          }}
        />
        <button className="btn-primary" disabled={!reason.trim()} onClick={send}>
          {t("verdict.send")}
        </button>
        <button className="btn-ghost" onClick={() => setReason(null)}>
          {t("common.cancel")}
        </button>
      </div>
    );
  }
  return (
    <div className="verdict" ref={self}>
      {onAccept && (
        <button className="btn-ghost verdict-ok" onClick={onAccept} title={t("verdict.acceptTitle")}>
          {t("verdict.accept")}
        </button>
      )}
      {onRedo && (
        <button className="btn-ghost" onClick={() => setReason("")} title={t("verdict.redoTitle")}>
          {t("verdict.redo")}
        </button>
      )}
    </div>
  );
}
