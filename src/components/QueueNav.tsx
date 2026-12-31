import { useEffect, useRef } from "react";
import { t } from "../lib/i18n";

export interface QueueProps {
  /** The card's place in the queue, from 1. */
  at: number;
  total: number;
  /** Left out at either end. */
  onNext?: () => void;
  onPrevious?: () => void;
}

/** From one card to review to the next without going back to the list (TOD-324): Alt + ↓ and Alt + ↑. */
export function QueueNav({ at, total, onNext, onPrevious }: QueueProps) {
  const self = useRef<HTMLSpanElement>(null);
  const go = useRef({ onNext, onPrevious });
  go.current = { onNext, onPrevious };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      // Alt + ↓ opens a list that has the focus.
      if ((e.target as HTMLElement | null)?.tagName === "SELECT") return;
      const windows = document.querySelectorAll(".modal");
      if (!windows[windows.length - 1]?.contains(self.current)) return;
      e.preventDefault();
      if (e.key === "ArrowDown") go.current.onNext?.();
      else go.current.onPrevious?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <span className="queue-nav" ref={self}>
      <button className="icon-btn" disabled={!onPrevious} onClick={onPrevious} title={t("queue.previous")}>
        ‹
      </button>
      <span className="muted">
        {at}/{total}
      </span>
      <button className="icon-btn" disabled={!onNext} onClick={onNext} title={t("queue.next")}>
        ›
      </button>
    </span>
  );
}
