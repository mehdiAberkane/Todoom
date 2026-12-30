import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { isTauri } from "./backend";
import { isNewer, missedUpdate } from "./missedUpdate";
import { notesSince } from "./updateNotes";

const FIRST_CHECK_MS = 5_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** Back on the app after this long without a check, it checks again. */
const LOOK_AGAIN_MS = 30 * 60_000;
const LOOK_TIMEOUT_MS = 10_000;

export type UpdateState =
  | { kind: "idle" }
  /** notes: what the release says to read before installing it (TOD-125). */
  | { kind: "available"; version: string; notes: string | null }
  /** newer: a version that came out after the one offered, installed in its place. */
  | { kind: "installing"; progress: number | null; newer?: { version: string; notes: string | null } }
  /** The version offered was taken back: nothing to install. */
  | { kind: "gone"; version: string }
  | { kind: "error"; message: string };

/** Result of a check asked for by hand, shown next to the button. */
export type CheckState = { kind: "idle" } | { kind: "checking" } | { kind: "upToDate" } | { kind: "failed"; message: string };

const saveNote = (version: string | null) => invoke<void>("save_update_note", { version });

/** The version noted by the last update, if the app still runs an older one; forgotten once installed. */
export async function readMissed(running: string): Promise<string | null> {
  const noted = await invoke<string | null>("update_note");
  const missed = missedUpdate(noted, running);
  if (noted && !missed) await saveNote(null);
  return missed;
}

/** Downloads and installs an update, its version noted just before (see missedUpdate.ts). */
export async function runUpdate(update: Pick<Update, "version" | "download" | "install">, onProgress: (progress: number) => void) {
  let total = 0;
  let done = 0;
  try {
    await update.download((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      if (e.event === "Progress") {
        done += e.data.chunkLength;
        if (total) onProgress(done / total);
      }
    });
    // Not being able to note it must not prevent the update.
    await saveNote(update.version).catch(() => {});
    // On Windows the installer closes the app itself; macOS needs the restart.
    await update.install();
    await invoke<void>("restart_app");
  } catch (e) {
    // Told right away by the app: not again at the next start.
    await saveNote(null).catch(() => {});
    throw e;
  }
}

type Found = Pick<Update, "version" | "body" | "download" | "install"> & Partial<Pick<Update, "currentVersion" | "rawJson">>;

/**
 * The update found, looked for again when it is asked for (TOD-303). A version found
 * hours ago was installed as it was, one behind when another had come out since; what
 * GitHub gives is always the last one, however many are skipped.
 */
export function updateKeeper(
  look: () => Promise<Found | null>,
  setState: (next: (now: UpdateState) => UpdateState) => void,
  now: () => number = Date.now,
) {
  let known: Found | null = null;
  let busy = false;
  let lookedAt = 0;

  const lookup = async () => {
    const found = await look();
    lookedAt = now();
    // An installation under way keeps the version it started with.
    if (busy) return found;
    known = found;
    // Nothing any more: a version offered until now was taken back.
    setState((s) => (found ? { kind: "available", version: found.version, notes: notesSince(found, found.currentVersion) } : s.kind === "available" ? { kind: "idle" } : s));
    return found;
  };

  return {
    lookup,
    /** Back on the app: the button is to name the right version already. */
    lookupIfOld: async () => {
      if (!busy && now() - lookedAt >= LOOK_AGAIN_MS) await lookup();
    },
    install: async () => {
      if (busy || !known) return;
      busy = true;
      const offered = known;
      setState(() => ({ kind: "installing", progress: null }));
      try {
        // Offline or GitHub down: the version already found, if it can be downloaded.
        const last = await look().catch(() => offered);
        if (!last) {
          known = null;
          setState(() => ({ kind: "gone", version: offered.version }));
          return;
        }
        known = last;
        // Asked to update: the newer one is told, not asked about again. Its notes start
        // after the version offered, whose notes were shown before.
        const newer = isNewer(last.version, offered.version) ? { version: last.version, notes: notesSince(last, offered.version) } : undefined;
        setState(() => ({ kind: "installing", progress: null, newer }));
        await runUpdate(last, (progress) => setState(() => ({ kind: "installing", progress, newer })));
      } catch (e) {
        setState(() => ({ kind: "error", message: String(e) }));
      } finally {
        busy = false;
      }
    },
  };
}

/** Checks GitHub Releases for a signed update and installs it on demand. */
export function useUpdater() {
  const [version, setVersion] = useState<string | null>(null);
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  const [checkState, setCheckState] = useState<CheckState>({ kind: "idle" });
  /** The version whose installation was started, while the app still runs an older one (TOD-198). */
  const [missed, setMissed] = useState<string | null>(null);
  const [{ lookup, lookupIfOld, install }] = useState(() => updateKeeper(() => check({ timeout: LOOK_TIMEOUT_MS }), setState));

  useEffect(() => {
    if (!isTauri) return;
    getVersion()
      .then(async (running) => {
        setVersion(running);
        setMissed(await readMissed(running));
      })
      .catch(() => {});
    // Offline or GitHub unreachable: try again at the next check.
    const run = () => lookup().catch(() => {});
    const back = () => lookupIfOld().catch(() => {});
    const first = window.setTimeout(run, FIRST_CHECK_MS);
    const timer = window.setInterval(run, CHECK_EVERY_MS);
    window.addEventListener("focus", back);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener("focus", back);
    };
  }, [lookup, lookupIfOld]);

  /** The same check, on demand, saying what it found. */
  const checkNow = useCallback(async () => {
    setCheckState({ kind: "checking" });
    try {
      const found = await lookup();
      setCheckState(found ? { kind: "idle" } : { kind: "upToDate" });
    } catch (e) {
      setCheckState({ kind: "failed", message: String(e) });
    }
  }, [lookup]);

  const forgetMissed = useCallback(() => {
    setMissed(null);
    saveNote(null).catch(() => {});
  }, []);

  return { version, state, install, checkState, checkNow, missed, forgetMissed };
}
