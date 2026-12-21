import { useEffect, useState } from "react";
import type { Card } from "../types";
import { byAgent, formatSpent, isRunning, MAX_MANUAL_MINUTES, runningFor, spentMs } from "../lib/timeTracking";
import { authorLabel } from "../lib/activity";
import { formatDateTime } from "../lib/utils";
import { locale, t } from "../lib/i18n";

export interface TimeProps {
  /** This computer, whose timer the buttons start and stop. */
  host: string;
  onStart: () => void;
  onStop: () => void;
  /** False when the minutes are refused. */
  onAdd: (minutes: number) => boolean;
  onRemove: (entryId: string) => void;
}

/** A clock that moves while a timer runs: the time shown is redrawn each minute. */
export function useMinuteTick(running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [running]);
  // A card whose timers are all stopped doesn't depend on the time.
  return now;
}

/**
 * Time worked on the card (TOD-267): the timer of this computer, the time spent next
 * to the estimate, and each stretch, which can be removed; minutes can be added by
 * hand. Written right away, like the claim, outside the window's draft.
 */
export function CardTime({ card, host, onStart, onStop, onAdd, onRemove }: TimeProps & { card: Card }) {
  const now = useMinuteTick(isRunning(card));
  const mine = runningFor(card, { host });
  const spent = spentMs(card, now);
  const agents = spentMs(card, now, byAgent);
  const [minutes, setMinutes] = useState("");
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const entries = card.time ?? [];

  const add = () => {
    const ok = onAdd(Number(minutes));
    setRefused(!ok);
    if (ok) setMinutes("");
  };

  return (
    <div className="card-time">
      <h4>{t("field.time")}</h4>
      <div className="card-time-row">
        <button className={mine ? "btn-primary small" : "btn-ghost small"} onClick={mine ? onStop : onStart} title={mine ? undefined : t("time.startTitle")}>
          {mine ? t("time.stop") : t("time.start")}
        </button>
        <span className={mine ? "time-running" : ""}>
          {card.estimate
            ? t("time.ofEstimate", { spent: formatSpent(spent), estimate: t("card.estimate", { n: card.estimate.toLocaleString(locale()) }) })
            : t("time.spent", { spent: formatSpent(spent) })}
        </span>
      </div>
      {agents > 0 && <p className="muted small">{t("time.agentPart", { spent: formatSpent(agents) })}</p>}
      <div className="card-time-row">
        <input
          type="number"
          min={1}
          max={MAX_MANUAL_MINUTES}
          step={5}
          placeholder={t("time.addMinutes")}
          aria-label={t("time.addMinutes")}
          value={minutes}
          onChange={(e) => (setMinutes(e.target.value), setRefused(false))}
          onKeyDown={(e) => e.key === "Enter" && minutes && add()}
        />
        <button className="btn-ghost small" onClick={add} disabled={!minutes}>
          {t("time.add")}
        </button>
      </div>
      {refused && <p className="link-refused">{t("time.addRefused")}</p>}
      {entries.length > 0 && (
        <button className="link small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {t("time.entries", { n: entries.length })}
        </button>
      )}
      {open && (
        <ul className="time-entries">
          {[...entries].reverse().map((e) => (
            <li key={e.id}>
              <span>{formatDateTime(e.start)}</span>
              <span>{e.end ? formatSpent(Date.parse(e.end) - Date.parse(e.start)) : t("time.running")}</span>
              <span className="muted">
                {authorLabel(e.by)}
                {e.manual ? ` · ${t("time.kindManual")}` : ""}
              </span>
              <button className="icon-btn" onClick={() => onRemove(e.id)} title={t("time.remove")} aria-label={t("time.remove")}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
