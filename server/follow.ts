// Tells when somebody else changes the data folder, for the open pages of `todoom serve`
// (TOD-317). The system says what moved, and only those files are looked at. File events
// are not reliable on a mounted Drive folder, so the whole folder is still listed: every
// few seconds until the system has proved it tells, then rarely.

import { statSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { INBOX_DIR, isDataDir, isDataFile, isHeartbeat, list, listAsync, listInbox, MAX_DATA_FILES, type Listed } from "./files";

/** The whole folder listed, when the system also tells what moves: only in case it missed something. */
const SWEEP_MS = 60_000;
/** A write touches several files (the card, its history): one word for them all. */
const SETTLE_MS = 150;

/** A folder is no file of ours, even where one could be. */
const isFile = (rel: string) => rel.endsWith(".json") && isDataFile(rel);
const stampOf = (l: { mtime: number; size: number }) => `${l.mtime}\0${l.size}`;

export interface Follower {
  start(): void;
  stop(): void;
  /** Files (or folders of them) this server just wrote or removed: no change made elsewhere. */
  wrote(rels: string[]): void;
}

export function followFolder(root: string, tell: () => void, pollMs = 5000, watching = true): Follower {
  /** What each file was when last looked at; null until the first listing. */
  let known: Map<string, string> | null = null;
  let running = false;
  /** The changes noted without a listing so far: one begun before the last of them is out of date. */
  let noted = 0;
  let proven = false;
  let watcher: FSWatcher | undefined;
  let sweep: NodeJS.Timeout | undefined;
  let settle: NodeJS.Timeout | undefined;
  let listing = false;
  let again = false;
  const moved = new Set<string>();
  /** Until the first listing is there: since when, what we wrote, and whether the system told anything else. */
  let started = 0;
  let missed = false;
  const ours = new Map<string, string>();

  const stampAt = (rel: string): string | undefined => {
    try {
      const s = statSync(join(root, rel));
      return stampOf({ mtime: s.mtimeMs, size: s.size });
    } catch {
      return undefined; // removed
    }
  };

  const stateOf = (listed: Listed[]) => {
    const state = new Map<string, string>();
    for (const l of listed) if (!isHeartbeat(l.rel)) state.set(l.rel, stampOf(l));
    for (const f of listInbox(root, false)) state.set(`${INBOX_DIR}/${f.name}`, String(f.size));
    return state;
  };

  const look = async (): Promise<void> => {
    if (listing) {
      again = true;
      return;
    }
    listing = true;
    clearTimeout(sweep);
    try {
      const before = noted;
      const listed = await listAsync(root, MAX_DATA_FILES);
      const now = stateOf(listed);
      if (!running) return;
      if (before !== noted) again = true;
      else {
        // The first one has nothing to compare with: a change made while it ran shows by its date.
        const changed = !known ? missed || listed.some((l) => l.mtime >= started && !isHeartbeat(l.rel) && ours.get(l.rel) !== stampOf(l)) : known.size !== now.size || [...now].some(([rel, stamp]) => known!.get(rel) !== stamp);
        known = now;
        if (changed) tell();
      }
    } catch {
      /* the folder is unreachable for now: next time */
    } finally {
      listing = false;
      if (running) {
        sweep = setTimeout(() => void look(), again ? Math.min(SETTLE_MS, pollMs) : proven ? Math.max(SWEEP_MS, pollMs) : pollMs);
        again = false;
      }
    }
  };

  /** Looks at the files the system named, and no other. */
  const check = () => {
    settle = undefined;
    const rels = [...moved];
    moved.clear();
    if (!known) {
      missed ||= rels.some((rel) => (isFile(rel) ? ours.get(rel) !== (stampAt(rel) ?? "") : !isDataDir(rel)));
      return;
    }
    // A folder came or went, or something in the inbox.
    if (rels.some((rel) => !isFile(rel))) return void look();
    let changed = false;
    for (const rel of rels) {
      const stamp = stampAt(rel);
      if (known.get(rel) === stamp) continue;
      changed = true;
      if (stamp) known.set(rel, stamp);
      else known.delete(rel);
    }
    if (!changed) return;
    noted++;
    tell();
  };

  const onEvent = (event: string, name: string | null) => {
    proven = true;
    const rel = name?.replaceAll("\\", "/");
    if (!rel || rel.endsWith(".tmp") || rel.endsWith(".part") || isHeartbeat(rel)) return;
    // A folder « changes » each time a file in it does, which is told on its own.
    if (!isFile(rel) && !(rel.startsWith(`${INBOX_DIR}/`) || (event === "rename" && isDataDir(rel)))) return;
    moved.add(rel);
    settle ??= setTimeout(check, SETTLE_MS);
  };

  return {
    start() {
      if (running) return;
      running = true;
      known = null;
      proven = false;
      started = Date.now();
      missed = false;
      ours.clear();
      if (watching)
        try {
          watcher = watch(root, { recursive: true }, onEvent);
          // The folder gone, or the drive: back to looking every few seconds.
          watcher.on("error", () => (proven = false));
        } catch {
          /* not on this system: the listing alone */
        }
      void look();
    },
    stop() {
      running = false;
      watcher?.close();
      watcher = undefined;
      clearTimeout(sweep);
      clearTimeout(settle);
      settle = undefined;
      moved.clear();
    },
    wrote(rels) {
      noted++;
      const state = known ?? ours;
      for (const rel of rels) {
        for (const key of state.keys()) if (key === rel || key.startsWith(`${rel}/`)) state.delete(key);
        if (isHeartbeat(rel)) continue;
        const stamp = isFile(rel) ? stampAt(rel) : undefined;
        if (stamp) state.set(rel, stamp);
        else if (!known && isFile(rel)) ours.set(rel, ""); // removed, and by us
        else if (isDataDir(rel)) for (const l of list(root, join(root, rel))) if (!isHeartbeat(l.rel)) state.set(l.rel, stampOf(l));
      }
    },
  };
}
