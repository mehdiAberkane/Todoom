// A lock on this computer around each write of the todoom command and of its MCP
// server: two Claude conversations writing to the same data folder at the same
// moment take turns, instead of numbering two cards alike or both taking the
// same card. The lock file lives in Todoom's local settings folder, not in the
// synced folder: between two computers, Drive's delay makes it useless, and the
// app already settles what they do (a card numbered twice gets a new number).

import { closeSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { uptime } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface LockOptions {
  /** Where the lock files go (Todoom's local settings folder). */
  dir: string;
  /** How long to wait for the lock before giving up. */
  waitMs?: number;
  /** For tests: how the lock file is created. */
  open?: (path: string) => number;
}

export class LockBusy extends Error {}
/** The lock can't be made at all: waiting would change nothing. */
export class LockUnwritable extends Error {}

const WAIT_MS = 10_000;
/**
 * A write holds the lock a few milliseconds. A lock younger than this is never
 * judged abandoned: on Windows a lock just given back can still be seen for an
 * instant, and taking it then could delete the lock of whoever took it next.
 */
const SURELY_ABANDONED_MS = 2_000;
/** Refused with no lock file there for this long: the folder can't be written, nobody holds anything. */
const UNWRITABLE_MS = 500;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms: number) => Atomics.wait(sleeper, 0, 0, ms);

/**
 * The folder as one name, however it is written: absolute, links and « .. » resolved,
 * one kind of separator, no trailing one (TOD-230). Not there yet: its absolute path.
 */
export function canonicalDir(dataDir: string): string {
  let path = resolve(dataDir);
  try {
    path = realpathSync.native(path);
  } catch {
    // Missing: the absolute path will do.
  }
  path = path.replaceAll("\\", "/");
  return path.length > 1 && !/^[A-Za-z]:\/$/.test(path) ? path.replace(/\/+$/, "") : path;
}

/** The lock file of a data folder: one per folder, named after its real path. */
export function lockPath(dataDir: string, dir: string): string {
  const name = createHash("sha1").update(canonicalDir(dataDir).toLowerCase()).digest("hex").slice(0, 16);
  return join(dir, "locks", `${name}.lock`);
}

const read = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * Whether the process that wrote a lock is gone. A living one keeps it however
 * long it takes (a big write, a slow Drive, a computer just woken up).
 */
function deadOwner(content: string): boolean {
  let owner: { pid?: number; at?: string };
  try {
    owner = JSON.parse(content) as typeof owner;
  } catch {
    // Empty or cut: its writer stopped between creating and writing it (the
    // caller only asks once the lock is older than SURELY_ABANDONED_MS).
    return true;
  }
  // Written before the computer started: its number may belong to another process now.
  if (owner.at && Date.parse(owner.at) < Date.now() - uptime() * 1000 - 60_000) return true;
  if (!owner.pid) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Takes an abandoned lock away, never one taken by someone else since it was judged; true when it did. */
function takeAway(path: string, judged: string): boolean {
  // By renaming it: only one taker can rename a given file.
  const aside = `${path}.${process.pid}.stale`;
  let taken = false;
  try {
    renameSync(path, aside);
    // Another's new lock, made in between: put back, unless there is one already.
    if (read(aside) === judged) taken = true;
    else linkSync(aside, path);
  } catch {
    /* another taker was first */
  }
  rmSync(aside, { force: true });
  return taken;
}

/** The lock file of a data folder left by a process that is gone, if any (TOD-162). */
export function abandonedLock(dataDir: string, dir: string): string | null {
  const path = lockPath(dataDir, dir);
  const content = read(path);
  if (content === null) return null;
  try {
    return Date.now() - statSync(path).mtimeMs > SURELY_ABANDONED_MS && deadOwner(content) ? path : null;
  } catch {
    return null;
  }
}

/** Errors meaning « someone else has it right now »: on Windows, a file being deleted answers EPERM. */
const BUSY = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

/**
 * Takes the lock of the data folder (waiting for it), returns the function that
 * gives it back. A lock left by a process that is gone is taken over.
 */
export function acquireLock(dataDir: string, opts: LockOptions): () => void {
  const path = lockPath(dataDir, opts.dir);
  const unwritable = (code: string) => new LockUnwritable(`Impossible d'écrire le verrou de Todoom (${code}) : vérifie les droits du dossier ${dirname(path)}.`);
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch (e) {
    throw unwritable((e as NodeJS.ErrnoException).code ?? String(e));
  }
  const open = opts.open ?? ((p: string) => openSync(p, "wx"));
  const deadline = Date.now() + (opts.waitMs ?? WAIT_MS);
  const token = randomUUID();
  let pause = 5;
  let refusedSince = 0;
  for (;;) {
    let refused: string;
    try {
      const fd = open(path);
      writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token }));
      closeSync(fd);
      return () => {
        // Only our own: never the lock of whoever has it now.
        if (!read(path)?.includes(token)) return;
        try {
          rmSync(path, { force: true });
        } catch {
          /* already being deleted */
        }
      };
    } catch (e) {
      refused = (e as NodeJS.ErrnoException).code ?? "";
      if (!BUSY.has(refused)) throw unwritable(refused || String(e));
    }
    let age: number | null = null;
    try {
      age = Date.now() - statSync(path).mtimeMs;
      refusedSince = 0;
    } catch {
      // No lock file: given back just now, or the folder refuses it.
      if (refused !== "EEXIST") {
        refusedSince ||= Date.now();
        if (Date.now() - refusedSince > UNWRITABLE_MS) throw unwritable(refused);
      }
    }
    if (age !== null && age > SURELY_ABANDONED_MS) {
      const content = read(path);
      // Taken: try again at once, however long judging it took.
      if (content !== null && deadOwner(content) && takeAway(path, content)) continue;
    }
    if (Date.now() > deadline) throw new LockBusy(`Todoom est occupé par une autre écriture (${path}) : réessaie dans un instant.`);
    sleep(pause);
    pause = Math.min(pause * 2, 50);
  }
}
