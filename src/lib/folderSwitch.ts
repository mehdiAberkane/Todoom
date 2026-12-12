// Changing the data folder (TOD-180): changes still waiting for the disk belong
// to the folder being left. They are tried once more, lost only if the user
// agrees, and never written in the new one.

/** The write queue of the folder in use. */
export interface Waiting {
  /** Changes the disk hasn't confirmed, as of now. */
  count: () => number;
  /** Tries them again; resolves once the attempt is over. */
  retry: () => Promise<void>;
  /** Writes nothing any more; resolves once the write in progress is over. */
  hold: () => Promise<void>;
  /** Writes again: the folder stays the one in use. */
  release: () => void;
}

/**
 * Runs `change` (the switch itself) once nothing would be lost, or `lose` says
 * the user agreed to it. Returns how many changes hold it back, 0 when done.
 */
export async function switchFolder(waiting: Waiting | null, lose: boolean, change: () => Promise<void>): Promise<number> {
  if (!waiting) {
    await change();
    return 0;
  }
  if (waiting.count()) await waiting.retry();
  if (waiting.count() && !lose) return waiting.count();
  await waiting.hold();
  try {
    // One made while the last write ended.
    if (waiting.count() && !lose) {
      const left = waiting.count();
      waiting.release();
      return left;
    }
    await change();
    return 0;
  } catch (e) {
    waiting.release();
    throw e;
  }
}
