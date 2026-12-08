// Long answers in pages (TOD-157): a whole board or search at once fills an agent's context.

export interface Page<T> {
  items: T[];
  total: number;
  /** How many come after these; 0 on the last page. */
  remaining: number;
  /** What to ask the next page with; absent on the last one. */
  nextCursor?: string;
}

/**
 * `limit` items from the cursor on. The cursor says how far the list was read and
 * which item was last: that item is looked for again, so one added or removed
 * before it neither repeats nor skips a card. Gone, or moved far away: the
 * position counts.
 */
export function page<T>(list: T[], keyOf: (item: T) => string, limit: number, cursor?: string): Page<T> | null {
  let start = 0;
  if (cursor !== undefined) {
    const parts = /^(\d+):([\s\S]*)$/.exec(cursor);
    if (!parts) return null;
    start = Number(parts[1]);
    const last = list.findIndex((item) => keyOf(item) === parts[2]);
    if (last >= 0 && Math.abs(last + 1 - start) <= limit) start = last + 1;
  }
  const items = list.slice(start, start + limit);
  const end = start + items.length;
  const remaining = Math.max(0, list.length - end);
  return { items, total: list.length, remaining, ...(remaining ? { nextCursor: `${end}:${keyOf(items[items.length - 1])}` } : {}) };
}
