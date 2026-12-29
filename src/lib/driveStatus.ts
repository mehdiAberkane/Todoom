// Whether Google Drive is there to carry the changes between the computers (TOD-300).
// Stopped, the files stay readable and everything seems to work, while nothing is sent
// or received any more. Only the application is watched: Google documents no way to know
// that it is paused, signed out, or done sending.

/** What the computer says (drive.rs). */
export interface DriveReport {
  /** The data folder is in Google Drive. */
  folder: boolean;
  /** Null where Drive can't be watched (Linux, a browser). */
  running: boolean | null;
  /** The application was found here: it can be started. */
  installed: boolean;
}

export type DriveState =
  /** Not asked yet, or the question failed. */
  | { kind: "unknown" }
  /** The data folder isn't in Google Drive, or Drive can't be watched here. */
  | { kind: "local" }
  | { kind: "active" }
  /** Drive runs, but this computer has no network. */
  | { kind: "offline" }
  /** Not running for a moment: closed, or starting again after an update or a sleep. */
  | { kind: "quiet"; since: number }
  | { kind: "stopped"; since: number };

/** What is kept from one look to the next. */
export interface DriveMemory {
  /** First look that found Drive stopped, while it stays so. */
  stoppedSince: number | null;
  lookedAt: number | null;
}

export const NO_MEMORY: DriveMemory = { stoppedSince: null, lookedAt: null };

/** How often the computer is asked. */
export const DRIVE_LOOK_MS = 30_000;
/** Drive starts again by itself after an update, and takes a while once the computer is on. */
export const DRIVE_GRACE_MS = 3 * 60_000;
/** Looks this far apart: the computer slept in between. */
const SLEPT_MS = 5 * 60_000;

export function look(memory: DriveMemory, report: DriveReport, now: number): DriveMemory {
  if (!report.folder || report.running !== false) return { stoppedSince: null, lookedAt: now };
  const { stoppedSince, lookedAt } = memory;
  // Stopped for a moment only when the computer went to sleep: Drive gets its time again.
  const slept = lookedAt !== null && now - lookedAt > SLEPT_MS;
  const brief = stoppedSince !== null && lookedAt !== null && lookedAt - stoppedSince < DRIVE_GRACE_MS;
  return { stoppedSince: stoppedSince === null || (slept && brief) ? now : stoppedSince, lookedAt: now };
}

export function driveState(memory: DriveMemory, report: DriveReport | null, online: boolean, now: number): DriveState {
  if (!report) return { kind: "unknown" };
  if (!report.folder || report.running === null) return { kind: "local" };
  if (memory.stoppedSince !== null) return { kind: now - memory.stoppedSince < DRIVE_GRACE_MS ? "quiet" : "stopped", since: memory.stoppedSince };
  return { kind: online ? "active" : "offline" };
}

/** The other computers, by the last time each had Todoom open, latest first. */
export const lastSeen = <T extends { host: string; at: string }>(presence: T[], host: string): T[] =>
  presence.filter((p) => p.host !== host && !Number.isNaN(Date.parse(p.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

// Known to be in Drive: a virtual drive disappears with the application, and its folder can
// no longer be recognised then.
const FOLDER_KEY = "todoom.driveFolder";
// This outage has been notified: once is enough, even when Todoom is started again.
const TOLD_KEY = "todoom.driveTold";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The report, with the folder still said to be in Drive once it was seen there. */
export function remembered(report: DriveReport, dataDir: string, store: Store): DriveReport {
  try {
    if (report.folder) store.setItem(FOLDER_KEY, dataDir);
    else if (report.running === false && store.getItem(FOLDER_KEY) === dataDir) return { ...report, folder: true };
  } catch {
    /* no storage: the report as it is */
  }
  return report;
}

/** True the first time Drive is found stopped, then not until it has run again. */
export function toTell(state: DriveState, store: Store): boolean {
  try {
    if (state.kind === "active" || state.kind === "offline") store.removeItem(TOLD_KEY);
    if (state.kind !== "stopped" || store.getItem(TOLD_KEY)) return false;
    store.setItem(TOLD_KEY, "1");
    return true;
  } catch {
    return false;
  }
}
