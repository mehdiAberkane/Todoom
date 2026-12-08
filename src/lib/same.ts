/** `before` when it holds the very same items as `now`, else `now`: what depends on the list isn't done again. */
export function sameItems<T>(before: T[] | undefined, now: T[]): T[] {
  return before && before.length === now.length && now.every((item, i) => item === before[i]) ? before : now;
}
