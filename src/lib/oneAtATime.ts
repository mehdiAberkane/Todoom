/**
 * Runs `work` once at a time (TOD-190). Asked while it runs, it runs again right
 * after, once for all who asked: they get the answer of that later run, which saw
 * everything up to their call. An older answer can thus never come after a newer one.
 */
export function oneAtATime<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const start = () => {
    const run = work().finally(() => {
      if (running === run) running = null;
    });
    return (running = run);
  };
  return () => {
    if (!running) return start();
    const again = () => {
      next = null;
      return start();
    };
    return (next ??= running.then(again, again));
  };
}
