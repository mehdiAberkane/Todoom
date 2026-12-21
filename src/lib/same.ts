/** `before` when it holds the very same items as `now`, else `now`: what depends on the list isn't done again. */
export function sameItems<T>(before: T[] | undefined, now: T[]): T[] {
  return before && before.length === now.length && now.every((item, i) => item === before[i]) ? before : now;
}

/**
 * The same for a record: each value goes through `same` (its own list, its own record),
 * and `before` comes back when nothing moved. Without a prototype, like the records read
 * from files: their keys are ids found there.
 */
export function sameRecord<T>(before: Record<string, T> | undefined, now: Record<string, T>, same: (before: T | undefined, now: T) => T = (_, value) => value): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  const keys = Object.keys(now);
  let moved = !before || Object.keys(before).length !== keys.length;
  for (const key of keys) {
    const was = before && Object.prototype.hasOwnProperty.call(before, key) ? before[key] : undefined;
    out[key] = same(was, now[key]);
    if (out[key] !== was) moved = true;
  }
  return moved ? out : before!;
}

/** `before` when each field holds the very same value as in `now`, else `now`. */
export function sameFields<T extends object>(before: T, now: T): T {
  const [was, is] = [Object.entries(before), Object.entries(now)];
  return was.length === is.length && is.every(([key, value]) => before[key as keyof T] === value) ? before : now;
}
