// What the app writes by itself waits for Google Drive first (TOD-194, TOD-195).
// The folder read is this computer's copy: Drive may not have brought yet what another
// one just wrote, and a whole file written from the old copy, with a newer date, would
// undo it everywhere. So a card or a board is only written once seen unchanged, look
// after look, for a few minutes. Counted from when this computer sees what is to be done:
// one that wakes up has yet to receive everything.

/** What waits: since when, and at which look it was last seen the same. */
export type Settling = Record<string, { since: number; last: number; updatedAt: string }>;
/** How long something must stay the same before the app writes it by itself. */
export const SETTLE_MS = 3 * 60_000;
/** Looks further apart than this don't add up: the computer slept, or was offline. */
export const SETTLE_GAP_MS = 5 * 60_000;

interface Stamped {
  id: string;
  updatedAt: string;
}

/**
 * The items to write now, and those to wait for. `atOnce`: the ones that needn't wait,
 * as the user has just changed them on this computer.
 */
export function settled<T>(items: T[], stampOf: (item: T) => Stamped, before: Settling, now: number, atOnce: (item: T) => boolean = () => false): { write: T[]; waiting: Settling } {
  const write: T[] = [];
  const waiting: Settling = {};
  for (const item of items) {
    const { id, updatedAt } = stampOf(item);
    const seen = before[id];
    const since = seen && seen.updatedAt === updatedAt && now - seen.last <= SETTLE_GAP_MS ? seen.since : now;
    if (atOnce(item) || now - since >= SETTLE_MS) write.push(item);
    else waiting[id] = { since, last: now, updatedAt };
  }
  return { write, waiting };
}

/** Remembers what each kind of upkeep waits for, from one look to the next. */
export function createSettler() {
  const kinds = new Map<string, Settling>();
  return {
    /** Everything of that kind to be done now, each time: what is left out is forgotten. */
    ready<T>(kind: string, items: T[], stampOf: (item: T) => Stamped, atOnce?: (item: T) => boolean, now = Date.now()): T[] {
      const { write, waiting } = settled(items, stampOf, kinds.get(kind) ?? {}, now, atOnce);
      kinds.set(kind, waiting);
      return write;
    },
    /** Whether something waits: it must be looked at again, and often enough (SETTLE_GAP_MS). */
    busy: () => [...kinds.values()].some((w) => Object.keys(w).length > 0),
  };
}
