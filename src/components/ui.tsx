import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n";

const stop = (e: React.PointerEvent) => e.stopPropagation();

/** Text that turns into an input on click. Stops pointer events so it works inside drag handles. */
export function InlineEdit({
  value,
  onSave,
  className = "",
  placeholder,
}: {
  value: string;
  onSave: (v: string) => void;
  className?: string;
  placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  if (!editing) {
    return (
      <span
        className={`inline-edit ${className}`}
        onPointerDown={stop}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        title={t("ui.renameTitle")}
      >
        {value || placeholder}
      </span>
    );
  }

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if (v && v !== value) onSave(v);
  };

  return (
    <input
      className={`inline-edit-input ${className}`}
      autoFocus
      value={draft}
      onPointerDown={stop}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setEditing(false);
      }}
      onFocus={(e) => e.target.select()}
    />
  );
}

/** Two-step delete: first click arms it, second click within 3s confirms. */
/** Something still going (TOD-123): a small ring turning, in the colour of the text around it. */
export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function DangerButton({
  onConfirm,
  children,
  confirmLabel = t("common.reallyQ"),
  className = "",
  title,
}: {
  onConfirm: () => void;
  children: ReactNode;
  confirmLabel?: string;
  className?: string;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      title={title}
      className={`btn-danger ${armed ? "armed" : ""} ${className}`}
      onPointerDown={stop}
      onClick={(e) => {
        e.stopPropagation();
        if (armed) onConfirm();
        else setArmed(true);
      }}
    >
      {armed ? confirmLabel : children}
    </button>
  );
}

export function Modal({ onClose, children, className = "" }: { onClose: () => void; children: ReactNode; className?: string }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const self = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Only the window on top closes: Escape in an image opened from a card closes the image, not the card.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const windows = document.querySelectorAll(".modal");
      if (windows[windows.length - 1] === self.current) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Rendered at the end of the page, not where it is opened: under a background
  // image the sidebar, columns and board header blur what is behind them
  // (backdrop-filter), which would keep a window opened there (the trash of
  // boards) inside them instead of the whole screen.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={self} className={`modal ${className}`} role="dialog">
        {children}
      </div>
    </div>,
    document.body,
  );
}
