// Snapshots of the data folder: every day, each computer keeps a dated copy of
// the data files on its own disk, outside the synced folder (see the backend's
// list/save/restore_snapshot). The last N daily ones are kept; one is also
// made before each restore, and on demand.
import type { FileEntry } from "../types";
import { isRestorable, sortSnapshotFiles } from "./dataPaths";
import { toISODate } from "./utils";
import { isCold } from "./coldStorage";
import { BilingualError } from "./bilingual";

export const DEFAULT_KEEP = 14;
/** The fewest daily snapshots ever kept: a shared setting lowered by mistake, or on purpose, can't empty the safety net (TOD-188). */
export const MIN_KEEP = 7;
export const MAX_KEEP = 365;
/** Snapshots made by hand or before a restore: the last ones kept, apart from the daily ones. */
const KEEP_OTHERS = 5;
/** No snapshot younger than this is ever pruned, whatever the settings say (TOD-150). */
export const KEEP_DAYS = 7;

export type SnapshotKind = "daily" | "manual" | "before-restore" | "before-purge";

export interface SnapshotInfo {
  name: string;
  size: number;
}

export interface Snapshot {
  version: 1;
  createdAt: string;
  host: string;
  files: Record<string, string>;
}

/**
 * The files a snapshot holds: the board, card, comment, history and attachment
 * descriptions, and the settings. Not the agent's state (boards/<id>/agents/) nor the
 * conflict copies put away (conflicts/), nor a file with a name Todoom doesn't write
 * (a Drive copy « board (1).json »): the same rule as the restore (TOD-109, TOD-216).
 */
export const isSnapshotData = isRestorable;

/** A snapshot of the files read; those that aren't valid JSON are left out (they would be restored broken). */
export function snapshotOf(files: FileEntry[], host: string, at = new Date()): Snapshot {
  const kept: Record<string, string> = {};
  for (const f of files) {
    if (!isSnapshotData(f.path)) continue;
    try {
      JSON.parse(f.content);
      kept[f.path] = f.content;
    } catch {
      // Damaged: the last good copy is in an earlier snapshot.
    }
  }
  return { version: 1, createdAt: at.toISOString(), host, files: kept };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-22" for the day's snapshot; "2026-11-22_09-30-00_manual" for the others. */
export function snapshotName(kind: SnapshotKind, at = new Date()): string {
  const day = toISODate(at);
  if (kind === "daily") return day;
  return `${day}_${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}_${kind}`;
}

/** What a name says: its kind, and its date (with the time for the others), to show. */
export function parseName(name: string): { kind: SnapshotKind; day: string; time: string | null } {
  const m = name.match(/^(\d{4}-\d{2}-\d{2})(?:_(\d{2})-(\d{2})-(\d{2})_(manual|before-restore|before-purge))?$/);
  if (!m) return { kind: "manual", day: name, time: null };
  return { kind: (m[5] as SnapshotKind | undefined) ?? "daily", day: m[1], time: m[2] ? `${m[2]}:${m[3]}` : null };
}

/** Whether today's snapshot is still to make. */
export const needsDaily = (names: string[], today: string) => !names.includes(today);

/**
 * The snapshots to delete: past the last `keep` daily ones (MIN_KEEP at least), and past the last few
 * others. Never a recent one, nor the last made before a restore: a lowered
 * setting and a run of new snapshots can't empty the safety net (TOD-150).
 */
export function toPrune(names: string[], keep = DEFAULT_KEEP, now = new Date()): string[] {
  const newestFirst = [...names].sort().reverse();
  const daily = newestFirst.filter((n) => parseName(n).kind === "daily");
  const others = newestFirst.filter((n) => parseName(n).kind !== "daily");
  const recent = toISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS + 1));
  const undo = others.find((n) => parseName(n).kind === "before-restore");
  return [...daily.slice(Math.max(MIN_KEEP, keep)), ...others.slice(KEEP_OTHERS)].filter((n) => n !== undo && parseName(n).day < recent);
}

/**
 * What a restore does to the data files: written back, and those made since removed.
 * The archive kept apart (TOD-122) is written back, never emptied: an older snapshot
 * doesn't hold the cards put away since, and they would be lost.
 */
export function restorePlan(snapshot: Pick<Snapshot, "files">, current: string[]): { write: [string, string][]; remove: string[]; skipped: string[] } {
  // A file Todoom doesn't write is left out, not a reason to refuse the snapshot (TOD-216).
  const sorted = sortSnapshotFiles(snapshot.files);
  if (!sorted) throw new Error("Instantané refusé : un chemin sort du dossier Todoom.");
  return {
    write: sorted.kept,
    skipped: sorted.skipped,
    remove: current.filter((p) => isSnapshotData(p) && !isCold(p) && !(p in snapshot.files)),
  };
}

/**
 * The most JSON data a load takes and a snapshot holds (TOD-270), as in the app (load.rs,
 * snapshots.rs): one limit, so that a folder that loads is also saved and restored.
 */
export const MAX_DATA_BYTES = 200 * 1024 * 1024;

/**
 * The biggest snapshot file read back. Its data, escaped inside JSON strings, takes more
 * room than the files themselves: this leaves that room, under the longest string
 * JavaScript holds (about 512 MB), so that the command and the server can still read it.
 */
export const MAX_SNAPSHOT_BYTES = 480 * 1024 * 1024;

const mb = (bytes: number) => Math.ceil(bytes / 1024 / 1024);

/** The data a snapshot holds, in bytes as on the disk. */
export const snapshotDataBytes = (snapshot: Pick<Snapshot, "files">) => {
  const encoder = new TextEncoder();
  return Object.values(snapshot.files).reduce((n, content) => n + encoder.encode(content).length, 0);
};

/** Refuses a snapshot holding more data than a load takes, saying how much, rather than writing part of it. */
export function checkSnapshotData(snapshot: Pick<Snapshot, "files">, max = MAX_DATA_BYTES) {
  const bytes = snapshotDataBytes(snapshot);
  if (bytes > max)
    throw new SnapshotRefused(
      `Instantané refusé : ${mb(bytes)} Mo de données, plus que la limite de ${mb(max)} Mo. Archive ou supprime des cartes terminées pour l'alléger.`,
      `Snapshot refused: ${mb(bytes)} MB of data, over the ${mb(max)} MB limit. Archive or delete finished cards to lighten it.`,
    );
}

/** Refuses a snapshot file too big to be read back. */
export function checkSnapshotFile(size: number, max = MAX_SNAPSHOT_BYTES) {
  if (size > max)
    throw new SnapshotRefused(
      `Instantané refusé : ${mb(size)} Mo, plus que la limite de ${mb(max)} Mo.`,
      `Snapshot refused: ${mb(size)} MB, over the ${mb(max)} MB limit.`,
    );
}

/** A snapshot that a restore would refuse, and why. */
export class SnapshotRefused extends BilingualError {}

/** What a dry run of a restore found: when it was made, how many files it would write, those it leaves out. */
export interface SnapshotCheck {
  createdAt: string | null;
  files: number;
  skipped: string[];
}

export interface OpenedSnapshot extends Omit<SnapshotCheck, "files"> {
  /** The files a restore writes back, with their content. */
  entries: [string, string][];
  /** Every path the snapshot holds: a data file not in it was made since. */
  all: Record<string, unknown>;
}

/**
 * Reads a snapshot as a restore does, without writing anything (TOD-259): JSON, every
 * path inside the data folder, every file valid. Throws SnapshotRefused, with the
 * reason, for one that couldn't be restored.
 */
export function openSnapshot(text: string): OpenedSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotRefused("Instantané abîmé : le fichier n'est pas du JSON valide.", "Damaged snapshot: the file isn't valid JSON.");
  }
  const { files, createdAt } = (raw ?? {}) as { files?: unknown; createdAt?: unknown };
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new SnapshotRefused("Instantané abîmé : aucun fichier dedans.", "Damaged snapshot: no file in it.");
  // A file Todoom doesn't write (a Drive copy « board (1).json »…) is left out and said,
  // not a reason to refuse the whole snapshot (TOD-216).
  const sorted = sortSnapshotFiles(files as Record<string, unknown>);
  if (!sorted) throw new SnapshotRefused("Instantané refusé : un chemin sort du dossier Todoom.", "Snapshot refused: a path leads outside the Todoom folder.");
  for (const [rel, content] of sorted.kept) {
    let valid = typeof content === "string";
    if (valid) {
      try {
        JSON.parse(content as string);
      } catch {
        valid = false;
      }
    }
    if (!valid) throw new SnapshotRefused(`Instantané abîmé : ${rel}`, `Damaged snapshot: ${rel}`);
  }
  return {
    createdAt: typeof createdAt === "string" && !Number.isNaN(Date.parse(createdAt)) ? createdAt : null,
    entries: sorted.kept as [string, string][],
    skipped: sorted.skipped,
    all: files as Record<string, unknown>,
  };
}

/** A dry run of a restore: what openSnapshot found, in numbers. */
export function checkSnapshot(text: string): SnapshotCheck {
  const { createdAt, entries, skipped } = openSnapshot(text);
  return { createdAt, files: entries.length, skipped };
}

// ---- The backups' witness (TOD-259) -----------------------------------------

/** Past this, the last valid snapshot is an alert. */
export const MAX_SNAPSHOT_AGE_MS = 48 * 3600 * 1000;

export interface SnapshotHealth {
  /** The last snapshot a restore would accept, null when there is none. */
  last: { name: string; at: string } | null;
  /** Why the newest snapshot would be refused, or why today's couldn't be made. */
  problem: string | null;
  /** No valid snapshot in the last 48 hours. */
  stale: boolean;
}

/** When a snapshot was made: from its content, else from its name (the day's end for a daily one). */
export function snapshotDate(name: string, createdAt: string | null): string {
  if (createdAt) return createdAt;
  const { day, time } = parseName(name);
  const at = new Date(`${day}T${time ?? "23:59:59"}`);
  return Number.isNaN(at.getTime()) ? new Date(0).toISOString() : at.toISOString();
}

/** Whether the backups are fine: an alert when something failed, or past 48 hours. */
export const backupAlert = (h: SnapshotHealth) => h.problem !== null || h.stale;

/** One snapshot's dry run: when it was made, or why a restore would refuse it. */
export type SnapshotAttempt = { name: string; at: string } | { name: string; error: string };

/** The snapshots to try, newest first (a daily one before the others of its day: it is made first). */
export const newestSnapshots = (names: string[], most = 10) =>
  [...names].sort((a, b) => snapshotOrder(b).localeCompare(snapshotOrder(a))).slice(0, most);

/**
 * The state of this computer's backups, from the dry runs of its newest snapshots, in
 * order, up to the first one that a restore would accept. The newest one refused is a
 * problem even when an older one is still good; that older one is what a restore could use.
 */
export function healthOf(attempts: SnapshotAttempt[], takeError: string | null = null, now = Date.now()): SnapshotHealth {
  const good = attempts.find((a): a is { name: string; at: string } => "at" in a) ?? null;
  const first = attempts[0];
  return {
    last: good,
    problem: takeError ?? (first && "error" in first ? `${first.name} : ${first.error}` : null),
    stale: !good || now - Date.parse(good.at) > MAX_SNAPSHOT_AGE_MS,
  };
}

/** One dry run, by the backend or the command. */
export function attemptOf(name: string, check: () => SnapshotCheck): SnapshotAttempt {
  try {
    return { name, at: snapshotDate(name, check().createdAt) };
  } catch (e) {
    return { name, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A sortable key: the day, then the time. */
const snapshotOrder = (name: string) => {
  const { day, time } = parseName(name);
  return `${day} ${time ?? "00:00:00"}`;
};
