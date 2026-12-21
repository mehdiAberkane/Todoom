import { useCallback, useRef, useState } from "react";

/** The same function at every render, calling the latest one given: memoised components keep their props. */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

/** The same for several functions at once: one object, made once. */
export function useStableActions<T extends object>(actions: T): T {
  const latest = useRef(actions);
  latest.current = actions;
  const [stable] = useState(
    () => Object.fromEntries(Object.keys(actions).map((key) => [key, (...args: unknown[]) => (latest.current[key as keyof T] as (...a: unknown[]) => unknown)(...args)])) as T,
  );
  return stable;
}
