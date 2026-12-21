// Reminders and due dates sent by `todoom serve` (TOD-264), so that they reach the phone
// when no computer is open. The same rules as the app's notifications (notify.ts): a
// reminder rings once at its time (the server's local time), the cards due today are
// said once a day from a given hour. What was sent is kept by the server, out of Drive.
import { dueOn, freshDue, noticesFor, reminderNotices, ringing, type DueMemory, type Notice, type Snapshot } from "./notify";
import { toISODate } from "./utils";

export interface PushMemory {
  /** The reminders sent, as ringing() keys: those still ringing only. */
  rung: string[];
  due: DueMemory | null;
}

/** From this hour, the cards due today are sent (server's local time). */
export const DUE_HOUR = 8;

/** The memory read back from the server's state file: anything else starts over. */
export function readMemory(raw: unknown): PushMemory | null {
  const m = raw as Partial<PushMemory> | null;
  if (!m || !Array.isArray(m.rung) || !m.rung.every((k) => typeof k === "string")) return null;
  const due = m.due && typeof m.due.day === "string" && Array.isArray(m.due.ids) ? { day: m.due.day, ids: m.due.ids.filter((i) => typeof i === "string") } : null;
  return { rung: m.rung, due };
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
  return {
    notices: [...reminderNotices(fresh), ...noticesFor([], due.fresh)],
    memory: { rung: ringingNow.map((r) => r.key), due: due.memory },
  };
}
