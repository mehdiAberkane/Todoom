import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FOCUSABLE, trapTarget } from "../lib/focusTrap";
import { t } from "../lib/i18n";
import { focusCard } from "../lib/keys";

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
  const titleId = useId();
  // Who had the keyboard before the window opened, read before anything in it takes the focus.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    // Only the window on top answers: Escape in an image opened from a card closes the image, not the card.
    const onKey = (e: KeyboardEvent) => {
      const windows = document.querySelectorAll(".modal");
      const el = self.current;
      if (!el || windows[windows.length - 1] !== el) return;
      if (e.key === "Escape") onCloseRef.current();
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((i) => i.getClientRects().length);
      const active = document.activeElement as HTMLElement | null;
      const target = trapTarget(items, active, el.contains(active), e.shiftKey);
      if (target || !items.length) {
        e.preventDefault();
        (target ?? el).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const el = self.current!;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const cardId = opener?.closest?.("[data-card-id]")?.getAttribute("data-card-id");
    return () => {
      // Once the window is really gone (React's development mode only pretends to remove it).
      queueMicrotask(() => {
        if (el.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
        if (opener?.isConnected) opener.focus({ preventScroll: true });
        else focusCard(cardId);
      });
    };
  }, [opener]);

  // The window is named after its title, else after what its field asks for.
  useEffect(() => {
    const el = self.current!;
    const title = el.querySelector<HTMLElement>("h2, h3, .modal-title");
    if (title) {
      title.id ||= titleId;
      el.setAttribute("aria-labelledby", title.id);
    } else el.setAttribute("aria-label", el.querySelector("input")?.placeholder || "Todoom");
  });

  // Rendered at the end of the page, not where it is opened: under a background
  // image the sidebar, columns and board header blur what is behind them
  // (backdrop-filter), which would keep a window opened there (the trash of
  // boards) inside them instead of the whole screen.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={self} className={`modal ${className}`} role="dialog" aria-modal="true" tabIndex={-1}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
