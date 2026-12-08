import { useEffect, useRef, useState } from "react";
import { describe, type UndoGroup } from "../lib/undo";
import { isTyping, modalOpen } from "../lib/keys";
import { t, tn } from "../lib/i18n";

const SHOWN_MS = 8_000;

const label = (group: UndoGroup) => {
  const { key, n, params } = describe(group);
  return tn(key as "undo.moved", n, params);
};

type Reverted = { group: UndoGroup; stale: number } | null;
interface Props {
  lastAction: UndoGroup | null;
  onUndo: () => Reverted;
  onRedo: () => Reverted;
}

/**
 * After an action, « Card moved · Undo » for a few seconds; Ctrl + Z (Cmd + Z)
 * undoes too, outside text fields and windows, as long as there is something to undo.
 * Ctrl + Y, or Ctrl + Shift + Z, does again what was just undone.
 */
export function UndoToast({ lastAction, onUndo, onRedo }: Props) {
  const [shown, setShown] = useState<{ text: string; undoable: boolean } | null>(null);
  // The newest action shown: after an undo, the one before comes back as the last, but isn't new.
  const seen = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const show = (text: string, undoable: boolean) => {
    setShown({ text, undoable });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShown(null), SHOWN_MS);
  };

  // A new action: offer to undo it.
  useEffect(() => {
    if (!lastAction || lastAction.id <= seen.current) return;
    seen.current = lastAction.id;
    show(label(lastAction), true);
  }, [lastAction]);

  const undo = () => {
    const result = onUndo();
    if (!result) return show(t("undo.nothing"), false);
    const text = result.stale ? tn("undo.stale", result.stale, { what: label(result.group) }) : t("undo.done", { what: label(result.group) });
    show(text, false);
  };
  const redo = () => {
    const result = onRedo();
    if (!result) return show(t("redo.nothing"), false);
    // The redone action is the last one again: said here, not offered as a new one.
    seen.current = Math.max(seen.current, result.group.id);
    const what = label(result.group);
    show(result.stale ? tn("redo.stale", result.stale, { what }) : t("redo.done", { what }), false);
  };
  const keys = useRef({ undo, redo });
  keys.current = { undo, redo };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const again = (key === "y" && !e.shiftKey) || (key === "z" && e.shiftKey);
      if (!again && !(key === "z" && !e.shiftKey)) return;
      // In a field, Ctrl + Z undoes the typing; with a window open, its own work.
      if (isTyping(e.target) || modalOpen()) return;
      e.preventDefault();
      keys.current[again ? "redo" : "undo"]();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!shown) return null;
  return (
    <div className="undo-toast" role="status">
      <span>{shown.text}</span>
      {shown.undoable && (
        <button className="link" onClick={undo} title={t("undo.title")}>
          {t("undo.button")}
        </button>
      )}
      <button className="icon-btn" onClick={() => setShown(null)} title={t("common.closeEsc")}>
        ✕
      </button>
    </div>
  );
}
