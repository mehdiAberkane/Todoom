import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppSettings } from "../types";
import type { Backend } from "./backend";
import type { IssueReason } from "./validate";
import { applyPatch, asShared, mergeSettings, parseLocal, splitSave, type LocalPatch, type LocalSettings } from "./localSettings";

/** This computer's settings file, as the app last read it. */
interface LocalState {
  local: LocalSettings;
  /** Why the file can't be used: it is ignored, and only overwritten when the user asks. */
  problem: IssueReason | null;
  /** The last read or write that failed (too big, disk error). */
  error: string | null;
}

const emptyPatch = (p: LocalPatch) => Object.keys(p.set).length === 0 && p.remove.length === 0;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The settings that apply on this computer (TOD-121): the shared ones of the data folder,
 * under those changed here, kept in this computer's own file. `save` sends each change
 * where it belongs; the file is read again when the window comes back, as the todoom
 * command may have changed it.
 */
export function useSettingsLayers(backend: Backend, base: AppSettings, saveBase: (s: AppSettings) => void) {
  const [state, setState] = useState<LocalState>({ local: {}, problem: null, error: null });
  // Writes one at a time, each on the file as it is then: none undoes another, nor a change of the command.
  /** The same, as soon as known: for what doesn't wait for a render. */
  const now = useRef<LocalSettings>({});
  const firstRead = useRef<Promise<void> | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const read = useCallback(async () => {
    try {
      const { local, problem } = parseLocal(await backend.localSettings());
      now.current = local;
      setState({ local, problem, error: null });
    } catch (e) {
      now.current = {};
      setState({ local: {}, problem: null, error: message(e) });
    }
  }, [backend]);

  useEffect(() => {
    firstRead.current ??= read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [read]);

  /** Changes the file: `force` writes over an unreadable one, else it is left alone. */
  const write = useCallback(
    (change: (local: LocalSettings) => LocalSettings, force = false) => {
      queue.current = queue.current.then(async () => {
        try {
          const fresh = force ? { local: {}, problem: null } : parseLocal(await backend.localSettings());
          if (fresh.problem) return setState({ local: {}, problem: fresh.problem, error: null });
          const local = change(fresh.local);
          await backend.saveLocalSettings(JSON.stringify(local, null, 2));
          now.current = local;
          setState({ local, problem: null, error: null });
        } catch (e) {
          setState((s) => ({ ...s, error: message(e) }));
        }
      });
      return queue.current;
    },
    [backend],
  );

  const settings = useMemo(() => mergeSettings(base, state.local), [base, state.local]);

  /** The settings of this computer over these shared ones, once its file was read: before, they would pass for untouched. */
  const settingsHere = useCallback(async (shared: AppSettings) => {
    await firstRead.current;
    return mergeSettings(shared, now.current);
  }, []);

  return {
    settings,
    settingsHere,
    local: state.local,
    problem: state.problem,
    error: state.error,
    save(next: AppSettings) {
      const { base: newBase, patch } = splitSave(base, state.local, next);
      if (newBase) saveBase(newBase);
      if (emptyPatch(patch) || state.problem) return;
      // Shown at once; the file follows.
      now.current = applyPatch(state.local, patch);
      setState((s) => ({ ...s, local: applyPatch(s.local, patch) }));
      write((local) => applyPatch(local, patch));
    },
    /** « revenir à la base » for one setting. */
    reset: (key: string) => write((local) => applyPatch(local, { set: {}, remove: [key] })),
    /** « Tout remettre comme la base »: empties the file, even an unreadable one (the user was told). */
    resetAll: () => write(() => ({}), true),
    /** « Faire de mes réglages la base »: the shared settings take this computer's, its file is emptied. */
    makeShared() {
      saveBase(asShared(base, state.local));
      return write(() => ({}), true);
    },
  };
}

export type SettingsLayers = ReturnType<typeof useSettingsLayers>;
