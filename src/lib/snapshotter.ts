// Taking and restoring snapshots through the backend; the rules are in snapshots.ts.
import { backend } from "./backend";
import { healthOf, needsDaily, newestSnapshots, snapshotDate, snapshotName, snapshotOf, toPrune, type SnapshotAttempt, type SnapshotHealth, type SnapshotKind } from "./snapshots";
import { toISODate } from "./utils";

/** Copies the data files now; null when some aren't downloaded yet (the copy would miss them). */
export async function takeSnapshot(kind: SnapshotKind, keep: number): Promise<string | null> {
  const { files, pending } = await backend.loadAll();
  if (pending.length) return null;
  // The archive kept apart too (TOD-122): a restore writes it back. Refused (over the caps
  // of a load, TOD-220), the snapshot fails and says why, rather than leaving it out unseen.
  const archive = await backend.readArchive();
  files.push(...archive);
  const name = snapshotName(kind);
  await backend.saveSnapshot(name, JSON.stringify(snapshotOf(files, await backend.hostname())));
  // A dry run of its restore, read back from the disk (TOD-259): a snapshot that couldn't be put back is said now.
  await backend.checkSnapshot(name);
  await prune(keep);
  return name;
}

export async function prune(keep: number) {
  const names = (await backend.listSnapshots()).map((s) => s.name);
  for (const name of toPrune(names, keep)) await backend.deleteSnapshot(name);
}

/**
 * Today's snapshot, if this computer hasn't made it yet. « waiting »: it couldn't be
 * made, some files aren't downloaded yet.
 */
export async function dailySnapshot(keep: number): Promise<"made" | "already" | "waiting"> {
  const names = (await backend.listSnapshots()).map((s) => s.name);
  if (!needsDaily(names, toISODate(new Date()))) return "already";
  return (await takeSnapshot("daily", keep)) ? "made" : "waiting";
}

/** Restores a snapshot, after keeping the current state in another one (so a restore can be undone). */
export async function restoreSnapshot(name: string, keep: number) {
  const before = await takeSnapshot("before-restore", keep);
  const result = await backend.restoreSnapshot(name);
  return { ...result, before };
}

/** The snapshots already found good: a snapshot is never rewritten, so one dry run is enough. */
const tried = new Map<string, SnapshotAttempt>();

/**
 * The state of this computer's backups (TOD-259): the last snapshot a restore would
 * accept, and why the newest one wouldn't, or why today's wasn't made (`takeError`).
 */
export async function snapshotHealth(takeError: string | null = null): Promise<SnapshotHealth> {
  const attempts: SnapshotAttempt[] = [];
  for (const { name, size } of await listed()) {
    const key = `${name} ${size}`;
    let attempt = tried.get(key);
    if (!attempt) {
      try {
        attempt = { name, at: snapshotDate(name, (await backend.checkSnapshot(name)).createdAt) };
        tried.set(key, attempt);
      } catch (e) {
        // Not kept: a file held by another program is tried again next time.
        attempt = { name, error: e instanceof Error ? e.message : String(e) };
      }
    }
    attempts.push(attempt);
    if ("at" in attempt) break;
  }
  return healthOf(attempts, takeError);
}

async function listed() {
  const all = await backend.listSnapshots();
  return newestSnapshots(all.map((s) => s.name)).map((name) => all.find((s) => s.name === name)!);
}
