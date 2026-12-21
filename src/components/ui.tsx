import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FOCUSABLE, trapTarget } from "../lib/focusTrap";
import { t } from "../lib/i18n";
import { LIMITS } from "../lib/validate";
import { focusCard } from "../lib/keys";

const stop = (e: React.PointerEvent) => e.stopPropagation();

/** Text that turns into an input on click. Stops pointer events so it works inside drag handles. */
/**
 * The whole of a text cut by "…", laid over it. The mouse goes through: a click
 * still reaches the text below, to rename it.
 */
function FullText({ text, at, className, onGone }: { text: string; at: DOMRect; className: string; onGone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(at.left);

  // Near the right edge, it moves left to stay in the window.
  useLayoutEffect(() => {
    const width = ref.current!.offsetWidth;
    setLeft(Math.max(8, Math.min(at.left, document.documentElement.clientWidth - width - 8)));
  }, [at, text]);

  // The text under it moves with the scroll, not this.
  useEffect(() => {
    window.addEventListener("scroll", onGone, true);
    return () => window.removeEventListener("scroll", onGone, true);
  });

  return createPortal(
    <div ref={ref} className="full-text" style={{ left, top: at.top }} aria-hidden>
      <div className={className}>{text}</div>
      <div className="full-text-hint">{t("ui.renameTitle")}</div>
    </div>,
    document.body,
  );
}

export function InlineEdit({
  value,
  onSave,
  className = "",
  placeholder,
  maxLength = LIMITS.name,
  label,
}: {
  value: string;
  onSave: (v: string) => void;
  className?: string;
  placeholder?: string;
  maxLength?: number;
  /** What is edited, for a screen reader (« Nom du tableau »). */
  label?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  // Where the cut text is while the mouse is on it: its full text shows there.
  const [cutAt, setCutAt] = useState<DOMRect | null>(null);
  // Edited from the keyboard: the focus comes back to the name, not to the top of the page.
  const refocus = useRef(false);
  const edit = () => {
    setCutAt(null);
    setDraft(value);
    setEditing(true);
  };

  if (!editing) {
    return (
      <>
        <button
          type="button"
          ref={(el) => {
            if (!el || !refocus.current) return;
            refocus.current = false;
            el.focus();
          }}
          className={`inline-edit ${className}`}
          aria-description={t("ui.renameKeys")}
          onKeyDown={(e) => {
            // Enter comes as a click. Neither starts the drag of the column it is in.
            if (e.key === "Enter" || e.key === " ") e.stopPropagation();
            if (e.key !== "F2") return;
            e.preventDefault();
            edit();
          }}
          onPointerDown={stop}
          onPointerEnter={(e) => {
            const el = e.currentTarget;
            if (el.scrollWidth > el.clientWidth) setCutAt(el.getBoundingClientRect());
          }}
          onPointerLeave={() => setCutAt(null)}
          onClick={edit}
          title={cutAt ? undefined : t("ui.renameTitle")}
        >
          {value || placeholder}
        </button>
        {cutAt && <FullText text={value} at={cutAt} className={className} onGone={() => setCutAt(null)} />}
      </>
    );
  }

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if (v && v !== value) onSave(v);
  };

  return (
    <input aria-label={label ?? t("ui.newName")}
      className={`inline-edit-input ${className}`}
      autoFocus
      maxLength={maxLength}
      value={draft}
      onPointerDown={stop}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Enter" && e.key !== "Escape") return;
        refocus.current = true;
        if (e.key === "Enter") commit();
        else setEditing(false);
      }}
      onFocus={(e) => e.target.select()}
    />
  );
}

/** How long a text is, shown once it comes near the most it can be. Nothing is cut: it is for the user to shorten. */
export function CharCount({ value, max }: { value: string; max: number }) {
  if (value.length <= max * 0.9) return null;
  const over = value.length > max;
  return (
    <span className={`char-count ${over ? "over" : "muted"}`} role={over ? "alert" : undefined}>
      {t("limit.count", { n: value.length, max })}
    </span>
  );
}

/** Why a window stays open: what it holds couldn't be read back once written. Nothing is lost unless the user says so. */
export function LimitBanner({ text, onDiscard }: { text: string; onDiscard: () => void }) {
  return (
    <div className="limit-banner" role="alert">
      <span>{text}</span>
      <DangerButton className="btn-ghost small" onConfirm={onDiscard} confirmLabel={t("common.sureQ")}>
        {t("limit.discard")}
      </DangerButton>
    </div>
  );
}

/** Something still going (TOD-123): a small ring turning, in the colour of the text around it. */
export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

/** Two-step delete: first click arms it, second click within 3s confirms. */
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
