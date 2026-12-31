// Reminders and due dates sent by `todoom serve` (TOD-264), so that they reach the phone
// when no computer is open. The same rules as the app's notifications (notify.ts): a
// reminder rings once at its time (the server's local time), the cards due today are
// said once a day from a given hour. And the cards handed back for the user's look, once each
// time one arrives (TOD-333), by the role of their column. What was sent is kept by the server, out of Drive.
import { dueOn, freshDue, noticesFor, reminderNotices, ringing, type Arrival, type DueMemory, type Notice, type Snapshot } from "./notify";
import { awaitsVerdict } from "./verdict";
import { toISODate } from "./utils";

export interface PushMemory {
  /** The reminders sent, as ringing() keys: those still ringing only. */
  rung: string[];
  due: DueMemory | null;
  /** The cards waiting for the user's look (TOD-333), as « card@column »; absent in a memory from before. */
  waiting?: string[];
}

/** Moved longer ago, a card seen there for the first time is an old file Drive brought late, not an arrival. */
const ARRIVAL_LASTS = 24 * 3600 * 1000;

/** The cards now in a review or « Echec » column, and those that came since `known`. */
function arrivedToReview(data: Snapshot, now: Date, known: string[] | undefined): { fresh: Arrival[]; waiting: string[] } {
  const before = new Set(known);
  const present = new Set<string>();
  const waiting: string[] = [];
  const fresh: Arrival[] = [];
  for (const board of data.boards) {
    for (const card of data.cards[board.id] ?? []) {
      present.add(card.id);
      if (board.archivedAt || !awaitsVerdict(card, board)) continue;
      const key = `${card.id}@${card.columnId}`;
      waiting.push(key);
      if (known && !before.has(key) && now.getTime() - Date.parse(card.updatedAt) < ARRIVAL_LASTS)
        fresh.push({ card, board, column: board.columns.find((c) => c.id === card.columnId)!.name });
    }
  }
  // A card Drive hides for a moment hasn't left its column: it doesn't arrive again.
  return { fresh, waiting: [...waiting, ...[...before].filter((k) => !present.has(k.slice(0, k.indexOf("@"))))] };
}

/** From this hour, the cards due today are sent (server's local time). */
export const DUE_HOUR = 8;

/** The memory read back from the server's state file: anything else starts over. */
export function readMemory(raw: unknown): PushMemory | null {
  const m = raw as Partial<PushMemory> | null;
  if (!m || !Array.isArray(m.rung) || !m.rung.every((k) => typeof k === "string")) return null;
  const due = m.due && typeof m.due.day === "string" && Array.isArray(m.due.ids) ? { day: m.due.day, ids: m.due.ids.filter((i) => typeof i === "string") } : null;
  const waiting = Array.isArray(m.waiting) ? { waiting: m.waiting.filter((k) => typeof k === "string") } : {};
  return { rung: m.rung, due, ...waiting };
}

/**
 * What to send now, and the memory after it. Without a memory (the first start), what
 * already rang is only noted: the computers notified it, a flood of old reminders helps nobody.
 */
export function pushesFor(data: Snapshot, now: Date, memory: PushMemory | null, dueHour = DUE_HOUR): { notices: Notice[]; memory: PushMemory } {
  const ringingNow = ringing(data, now);
  const sent = new Set(memory?.rung ?? ringingNow.map((r) => r.key));
  const fresh = ringingNow.filter((r) => !sent.has(r.key));
  const today = toISODate(now);
  const due = now.getHours() >= dueHour ? freshDue(dueOn(data, today), today, memory ? memory.due : { day: today, ids: dueOn(data, today).map((d) => d.card.id) }) : { fresh: [], memory: memory?.due ?? null };
  const review = arrivedToReview(data, now, memory?.waiting);
  return {
    notices: [...reminderNotices(fresh), ...noticesFor(review.fresh, due.fresh)],
    memory: { rung: ringingNow.map((r) => r.key), due: due.memory, waiting: review.waiting },
  };
}
