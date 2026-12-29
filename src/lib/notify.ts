// What deserves a notification: a card that another computer, the CLI
// or an agent put in a watched column (« A verifier », « Echec »…), and the
// cards due today. Only the changes read from the data folder are compared, so
// a card moved in this window never notifies its own mover.
import type { AppSettings, Board, Card } from "../types";
import { isClosed } from "./links";
import { refOf } from "./shortid";
import { t, tn } from "./i18n";

/** Watched columns when none were chosen, in French and English. */
export const DEFAULT_NOTIFY_COLUMNS = ["A verifier", "Echec", "To review", "Failed"];

export interface NotifySettings {
  /** Every notification, whatever it is about: the PR/MR watch asks for it too. */
  enabled: boolean;
  /** Those of the cards. */
  cards: boolean;
  columns: string[];
  due: boolean;
}

export function notifySettings(settings: AppSettings): NotifySettings {
  const n = settings.notifications;
  return { enabled: n?.enabled ?? true, cards: n?.cards ?? true, columns: n?.columns ?? DEFAULT_NOTIFY_COLUMNS, due: n?.due ?? true };
}

/** The switch at the top of the settings: off, nothing is shown on this computer (TOD-299). */
export const notificationsOn = (settings: AppSettings): boolean => notifySettings(settings).enabled;

/** Whether the cards may notify: their own choice, under that switch. */
export function cardsNotify(settings: AppSettings): boolean {
  const n = notifySettings(settings);
  return n.enabled && n.cards;
}

export const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export interface Snapshot {
  boards: Board[];
  cards: Record<string, Card[]>;
}

export interface Arrival {
  card: Card;
  board: Board;
  column: string;
}

function live(data: Snapshot) {
  const out: { card: Card; board: Board }[] = [];
  for (const board of data.boards) {
    if (board.archivedAt) continue;
    for (const card of data.cards[board.id] ?? []) if (!card.archivedAt) out.push({ card, board });
  }
  return out;
}

/**
 * Cards now in a watched column that weren't there before: moved there, moved
 * from another board, or (when the previous read was complete, so it isn't just
 * a file Drive downloaded late) created there.
 */
export function arrivals(prev: Snapshot, next: Snapshot, columns: string[], prevComplete: boolean): Arrival[] {
  const watched = new Set(columns.map(plain));
  const before = new Map(live(prev).map((x) => [x.card.id, x.card]));
  const out: Arrival[] = [];
  for (const { card, board } of live(next)) {
    const column = board.columns.find((c) => c.id === card.columnId);
    if (!column || !watched.has(plain(column.name))) continue;
    const old = before.get(card.id);
    if (old ? old.columnId === card.columnId && old.boardId === card.boardId : !prevComplete) continue;
    out.push({ card, board, column: column.name });
  }
  return out;
}

/** Cards due on `today` (YYYY-MM-DD, local) that aren't finished. */
export function dueOn(data: Snapshot, today: string): { card: Card; board: Board }[] {
  return live(data).filter(({ card, board }) => card.due?.slice(0, 10) === today && !isClosed(card, board));
}

/** A reminder older than this is no longer worth a notification (the app was closed). */
const REMINDER_LASTS = 7 * 24 * 3600 * 1000;

/** The unfinished cards whose reminder has rung by `now`. A key per card and time: a new time rings again. */
export function ringing(data: Snapshot, now: Date): { card: Card; board: Board; key: string }[] {
  return live(data).flatMap(({ card, board }) => {
    if (!card.remindAt || isClosed(card, board)) return [];
    // Without a time zone, a date and time is read in this computer's own.
    const since = now.getTime() - new Date(card.remindAt).getTime();
    return since >= 0 && since < REMINDER_LASTS ? [{ card, board, key: `${card.id}@${card.remindAt}` }] : [];
  });
}

/**
 * One notification per reminder that rang, a single one past a few (the app was closed).
 * It stays until it is closed: missed, a reminder is of no use, and the popup leaves no
 * trace in the system's notification centre (TOD-212).
 */
export const reminderNotices = (rung: { card: Card; board: Board }[]): Notice[] =>
  rung.length > MAX_SINGLE
    ? [{ tone: "remind", title: tn("notify.remindMany", rung.length), body: rung.map((r) => label(r.card, r.board)).join("\n"), stays: true }]
    : rung.map(({ card, board }) => ({ tone: "remind", title: t("notify.remind"), body: `${label(card, board)}\n${board.name}`, stays: true, card: idsOf(card, board) }));

/** Due cards already notified today on this computer; a new day starts over. */
export interface DueMemory {
  day: string;
  ids: string[];
}

export function freshDue<T extends { card: Card }>(due: T[], today: string, memory: DueMemory | null): { fresh: T[]; memory: DueMemory } {
  const seen = new Set(memory?.day === today ? memory.ids : []);
  const fresh = due.filter((x) => !seen.has(x.card.id));
  return { fresh, memory: { day: today, ids: [...seen, ...fresh.map((x) => x.card.id)] } };
}

export interface Notice {
  /** What it is about: its color in the popup. */
  tone: "arrived" | "due" | "remind" | "info";
  title: string;
  /** Its first line stands out. */
  body: string;
  /** Shown until closed, not a few seconds. */
  stays?: boolean;
  /** The card a click opens. */
  card?: { boardId: string; cardId: string };
}

const idsOf = (card: Card, board: Board) => ({ boardId: board.id, cardId: card.id });

const label = (card: Card, board: Board) => {
  const ref = refOf(board, card);
  return ref ? `${ref} · ${card.title}` : card.title;
};

/** At most a few notifications per read: past that, one sums them up. */
const MAX_SINGLE = 3;

export function noticesFor(arrived: Arrival[], due: { card: Card; board: Board }[]): Notice[] {
  const out: Notice[] = [];
  if (arrived.length > MAX_SINGLE) {
    out.push({ tone: "arrived", title: tn("notify.arrivedMany", arrived.length), body: arrived.map((a) => `${label(a.card, a.board)} → ${a.column}`).join("\n") });
  } else {
    for (const a of arrived) out.push({ tone: "arrived", title: t("notify.arrived", { column: a.column }), body: `${label(a.card, a.board)}\n${a.board.name}`, card: idsOf(a.card, a.board) });
  }
  if (due.length === 1) out.push({ tone: "due", title: t("notify.dueOne"), body: `${label(due[0].card, due[0].board)}\n${due[0].board.name}`, card: idsOf(due[0].card, due[0].board) });
  else if (due.length > 1) out.push({ tone: "due", title: tn("notify.dueMany", due.length), body: due.map((d) => label(d.card, d.board)).join("\n") });
  return out;
}

