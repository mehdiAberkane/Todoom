/** A cache of texts that forgets the ones unused the longest once it holds more than `max` characters. */
export function textCache(max: number) {
  const kept = new Map<string, string>();
  let size = 0;
  return {
    get(key: string): string | undefined {
      const value = kept.get(key);
      if (value !== undefined) {
        // Read again: last to be forgotten.
        kept.delete(key);
        kept.set(key, value);
      }
      return value;
    },
    set(key: string, value: string) {
      size += value.length - (kept.get(key)?.length ?? 0);
      kept.delete(key);
      kept.set(key, value);
      for (const [old, text] of kept) {
        if (size <= max || old === key) break;
        kept.delete(old);
        size -= text.length;
      }
    },
  };
}
