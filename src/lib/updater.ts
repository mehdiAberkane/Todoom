import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isTauri } from "./backend";
import { missedUpdate } from "./missedUpdate";
import { updateNotes } from "./updateNotes";

const FIRST_CHECK_MS = 5_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

export type UpdateState =
  | { kind: "idle" }
  /** notes: what the release says to read before installing it (TOD-125). */
  | { kind: "available"; version: string; notes: string | null }
  | { kind: "installing"; progress: number | null }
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
    await relaunch();
  } catch (e) {
    // Told right away by the app: not again at the next start.
    await saveNote(null).catch(() => {});
    throw e;
  }
}

/** Checks GitHub Releases for a signed update and installs it on demand. */
export function useUpdater() {
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  const [checkState, setCheckState] = useState<CheckState>({ kind: "idle" });
  /** The version whose installation was started, while the app still runs an older one (TOD-198). */
  const [missed, setMissed] = useState<string | null>(null);

  const lookup = useCallback(async () => {
    const found = await check();
    if (found) {
      setUpdate(found);
      setState((s) => (s.kind === "installing" ? s : { kind: "available", version: found.version, notes: updateNotes(found.body) }));
    }
    return found;
  }, []);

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
    const first = window.setTimeout(run, FIRST_CHECK_MS);
    const timer = window.setInterval(run, CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [lookup]);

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

  const install = useCallback(async () => {
    if (!update) return;
    setState({ kind: "installing", progress: null });
    try {
      await runUpdate(update, (progress) => setState({ kind: "installing", progress }));
    } catch (e) {
      setState({ kind: "error", message: String(e) });
    }
  }, [update]);

  const forgetMissed = useCallback(() => {
    setMissed(null);
    saveNote(null).catch(() => {});
  }, []);

  return { version, state, install, checkState, checkNow, missed, forgetMissed };
}
