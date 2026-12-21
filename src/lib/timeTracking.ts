// Time really worked on a card (TOD-267): a timer started and stopped, or a
// length written by hand. Each stretch is kept on the card with who did it, so
// an agent's time stays apart from the user's, and the CSV can say who did what.
import type { Author, Board, Card, TimeEntry } from "../types";
import { refOf } from "./shortid";
import { uid } from "./utils";
import { locale, t } from "./i18n";

const MINUTE = 60_000;
/** The most stretches one card keeps; the oldest go first past it. */
export const MAX_TIME_ENTRIES = 500;
/** A stretch written by hand: up to 24 hours. */
export const MAX_MANUAL_MINUTES = 24 * 60;

const entries = (card: Pick<Card, "time">): TimeEntry[] => card.time ?? [];
const sameWriter = (a: Author, b: Author) => a.host === b.host && (a.agent ?? "") === (b.agent ?? "");
const lengthOf = (e: TimeEntry, now: number) => Math.max(0, (e.end ? Date.parse(e.end) : now) - Date.parse(e.start)) || 0;

/** Time spent on the card, in ms; a running timer counts up to `now`. Only `who`'s time when given (agents apart from the user). */
export function spentMs(card: Pick<Card, "time">, now = Date.now(), only?: (e: TimeEntry) => boolean): number {
  return entries(card)
    .filter((e) => !only || only(e))
    .reduce((sum, e) => sum + lengthOf(e, now), 0);
}

export const byAgent = (e: TimeEntry) => !!e.by.agent;
export const byHand = (e: TimeEntry) => !e.by.agent;

/** The timer running on this card for `who`, if any. */
export const runningFor = (card: Pick<Card, "time">, who: Author) => entries(card).find((e) => !e.end && sameWriter(e.by, who));
/** Whether any timer runs on the card. */
export const isRunning = (card: Pick<Card, "time">) => entries(card).some((e) => !e.end);

const withEntries = (card: Card, list: TimeEntry[]): Card => {
  const { time: _old, ...rest } = card;
  return list.length ? { ...rest, time: list.slice(-MAX_TIME_ENTRIES) } : rest;
};

/** The card with a timer started for `who`; unchanged when one already runs. */
export function startTimer(card: Card, who: Author, at = new Date()): Card {
  if (runningFor(card, who)) return card;
  return withEntries(card, [...entries(card), { id: uid(), start: at.toISOString(), end: null, by: who }]);
}

/** The card with `who`'s timer stopped; unchanged when none runs. A timer stopped under a minute is dropped: a click too many. */
export function stopTimer(card: Card, who: Author, at = new Date()): Card {
  const running = runningFor(card, who);
  if (!running) return card;
  const end = Math.max(Date.parse(running.start), at.getTime());
  if (end - Date.parse(running.start) < MINUTE) return withEntries(card, entries(card).filter((e) => e.id !== running.id));
  return withEntries(card, entries(card).map((e) => (e.id === running.id ? { ...e, end: new Date(end).toISOString() } : e)));
}

/** The cards on which `who` has a timer running, but `except`: to stop before another starts (one timer at a time). */
export const runningElsewhere = (cards: Iterable<Card>, who: Author, except: string) => [...cards].filter((c) => c.id !== except && !!runningFor(c, who));

/** The cards to write to start `who`'s timer on `card`: those where it runs stopped, then `card` started (unless it already runs there). */
export function timerStarted(all: Iterable<Card>, card: Card, who: Author, at = new Date()): Card[] {
  const started = startTimer(card, who, at);
  return [...runningElsewhere(all, who, card.id).map((c) => stopTimer(c, who, at)), ...(started === card ? [] : [started])];
}

/** A length of time written by hand, ending at `at`. Refused (null) when it isn't 1 to 1440 minutes. */
export function addManual(card: Card, who: Author, minutes: number, at = new Date()): Card | null {
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_MANUAL_MINUTES) return null;
  const end = at.getTime();
  const entry: TimeEntry = { id: uid(), start: new Date(end - Math.round(minutes) * MINUTE).toISOString(), end: new Date(end).toISOString(), by: who, manual: true };
  return withEntries(card, [...entries(card), entry]);
}

/** The card without one of its stretches. */
export const removeEntry = (card: Card, id: string): Card => withEntries(card, entries(card).filter((e) => e.id !== id));

/** « 2 h 05 », « 25 min », « 0 min ». */
export function formatSpent(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return t("time.minutes", { n: minutes });
  return t("time.hours", { h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, "0") });
}

/** Hours, rounded to the hundredth: for the CSV and the gap to the estimate. */
export const hoursOf = (ms: number) => Math.round((ms / 3_600_000) * 100) / 100;

/**
 * How far the time spent is from the estimate, on average, in hours: positive when
 * the work took longer. Only cards with both. Null when none has.
 */
export function estimateGap(cards: Card[], now = Date.now()): { hours: number; cards: number } | null {
  const gaps = cards.filter((c) => c.estimate && spentMs(c, now) > 0).map((c) => hoursOf(spentMs(c, now)) - (c.estimate ?? 0));
  if (!gaps.length) return null;
  return { hours: Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10, cards: gaps.length };
}

/** The gap per label of a board (as estimateGap), labels without cards having both left out. */
export function estimateGapByLabel(board: Board, cards: Card[], now = Date.now()) {
  return board.labels.flatMap((label) => {
    const gap = estimateGap(
      cards.filter((c) => c.labels.includes(label.id)),
      now,
    );
    return gap ? [{ label, ...gap }] : [];
  });
}

const cell = (value: string | number, sep: string) => {
  const s = String(value);
  // A cell starting with = + - @ would be run as a formula by a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /["\r\n]/.test(safe) || safe.includes(sep) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * One line per stretch of time started from `from` to `to` (YYYY-MM-DD, both included,
 * the reader's days), on the given boards: for a report or an invoice. A timer still
 * running counts up to `now`.
 */
export function timeCsv(list: { board: Board; cards: Card[] }[], from: string, to: string, sep = ";", now = new Date()): string {
  const header = ["date", "board", "ref", "title", "labels", "start", "end", "minutes", "hours", "who", "kind"].map((k) => t(`time.csv.${k}` as "time.csv.date"));
  // Each row with its start, to sort by time: the clock shown (« 02:00 PM ») doesn't sort.
  const rows: { start: string; cells: (string | number)[] }[] = [];
  const day = (iso: string) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  for (const { board, cards } of list) {
    for (const card of cards) {
      for (const e of entries(card)) {
        const date = day(e.start);
        if (date < from || date > to) continue;
        const ms = lengthOf(e, now.getTime());
        const labels = card.labels.map((id) => board.labels.find((l) => l.id === id)?.name).filter(Boolean).join(", ");
        const kind = e.by.agent ? t("time.kindAgent") : e.manual ? t("time.kindManual") : t("time.kindTimer");
        rows.push({ start: e.start, cells: [date, board.name, refOf(board, card) ?? "", card.title, labels, clock(e.start), e.end ? clock(e.end) : t("time.running"), Math.round(ms / MINUTE), hoursOf(ms).toLocaleString(locale()), e.by.agent ? `${e.by.agent} (${e.by.host})` : e.by.host, kind] });
      }
    }
  }
  rows.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return "\ufeff" + [header, ...rows.map((r) => r.cells)].map((r) => r.map((v) => cell(v, sep)).join(sep)).join("\r\n") + "\r\n";
}

/** A file name for the time of a period: todoom-temps-2026-12-01-2026-12-31.csv. */
export const timeFileName = (from: string, to: string) => `${t("time.fileName")}-${from}-${to}.csv`;
