// How the last load of the folder went, for « Santé du dossier » (TOD-262): what the
// disk side measured (listing, reading, cache), what the page measured (receiving,
// reading and drawing), the folder's size by board and how it grows, and the boards
// that keep the most finished cards. Checked against the bounds of TOD-114.
import type { Board, Card, FileEntry } from "../types";
import { isDoneColumn } from "./links";
import { localGet, localSet, toISODate } from "./utils";

/** What the app's backend measured of a load (absent from the browser's). */
export interface ServerLoadStats {
  listed: number;
  listingMs: number;
  totalMs: number;
  read: number;
  cached: number;
}

export interface LoadStats {
  at: string;
  /** Files sent to the page, and their size in bytes. */
  files: number;
  bytes: number;
  /** Size and files by board (« boards/<id>/… »); what lies outside a board under « ». */
  boards: { id: string; files: number; bytes: number }[];
  /** From asking the files to having them, then to have read and drawn them, in ms. */
  receivedMs: number;
  drawnMs?: number;
  server?: ServerLoadStats;
}

/** TOD-114's bounds: the data a page reads at once, and the time to read and draw it. */
export const SIZE_BOUND = 20 * 1024 * 1024;
export const DRAW_BOUND_MS = 100;
/** Past them, listing the folder (TOD-248) and receiving its files (TOD-247) would be worth their own work. */
export const LISTING_BOUND_MS = 300;
export const RECEIVE_BOUND_MS = 100;

/** The time the files took to reach the page, the folder's own part taken out; null when it isn't known apart. */
export const receiveMs = (stats: Pick<LoadStats, "receivedMs" | "server">): number | null => (stats.server ? Math.max(0, stats.receivedMs - stats.server.totalMs) : null);

const encoder = new TextEncoder();
const sizeOf = (s: string) => {
  // Bytes on disk are UTF-8: count them without building the bytes for plain ASCII.
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7f]*$/.test(s) ? s.length : encoder.encode(s).length;
};

/** The figures of the files a load brought; drawnMs is added once the page has drawn them. */
export function statsOf(files: FileEntry[], receivedMs: number, server?: ServerLoadStats, at = new Date()): LoadStats {
  const boards = new Map<string, { id: string; files: number; bytes: number }>();
  let bytes = 0;
  for (const f of files) {
    const size = sizeOf(f.content);
    bytes += size;
    const id = /^boards\/([^/]+)\//.exec(f.path)?.[1] ?? "";
    const entry = boards.get(id) ?? { id, files: 0, bytes: 0 };
    entry.files++;
    entry.bytes += size;
    boards.set(id, entry);
  }
  return { at: at.toISOString(), files: files.length, bytes, boards: [...boards.values()].sort((a, b) => b.bytes - a.bytes), receivedMs: Math.round(receivedMs), ...(server ? { server } : {}) };
}

const HISTORY_KEY = "todoom-folder-size";
/** One size a day, for the last 60 days. */
const HISTORY_DAYS = 60;

type SizeDay = { day: string; bytes: number; files: number };

function sizeHistory(): SizeDay[] {
  try {
    const list = JSON.parse(localGet(HISTORY_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((d): d is SizeDay => !!d && typeof d.day === "string" && typeof d.bytes === "number" && typeof d.files === "number") : [];
  } catch {
    return [];
  }
}

/** Keeps today's size of the folder (the last of the day wins) on this computer. */
export function recordSize(stats: Pick<LoadStats, "bytes" | "files">, now = new Date()): void {
  const day = toISODate(now);
  const list = sizeHistory().filter((d) => d.day !== day);
  list.push({ day, bytes: stats.bytes, files: stats.files });
  localSet(HISTORY_KEY, JSON.stringify(list.sort((a, b) => a.day.localeCompare(b.day)).slice(-HISTORY_DAYS)));
}

/** The size the folder had about `days` ago (the closest day kept at or before), or null. */
export function sizeAgo(days: number, now = new Date()): SizeDay | null {
  const target = new Date(now);
  target.setDate(target.getDate() - days);
  const limit = toISODate(target);
  const before = sizeHistory().filter((d) => d.day <= limit);
  return before[before.length - 1] ?? null;
}

/** The boards keeping the most finished cards on the board (not archived): archiving them lightens every load (TOD-246). */
export function mostDone(boards: Board[], cards: Record<string, Card[]>, count = 5): { board: Board; done: number }[] {
  return boards
    .filter((b) => !b.archivedAt)
    .map((board) => {
      const done = new Set(board.columns.filter(isDoneColumn).map((c) => c.id));
      return { board, done: (cards[board.id] ?? []).filter((c) => !c.archivedAt && done.has(c.columnId)).length };
    })
    .filter((b) => b.done > 0)
    .sort((a, b) => b.done - a.done)
    .slice(0, count);
}

/** « 1,2 Mo », « 850 ko ». */
export function formatBytes(bytes: number, locale = "fr"): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} ${locale.startsWith("fr") ? "Mo" : "MB"}`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString(locale)} ${locale.startsWith("fr") ? "ko" : "KB"}`;
}
