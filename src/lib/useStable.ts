import { useCallback, useRef } from "react";

/** The same function at every render, calling the latest one given: memoised components keep their props. */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}
