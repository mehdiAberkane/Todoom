// The local trash (TOD-260): what is deleted for good from the data folder is moved
// first into a folder of this computer, outside Drive, next to the snapshots, and
// kept 30 days. Snapshots hold the JSON files, never the attached files themselves:
// without it, a purged board, a removed attachment or a card deleted by an agent
// would be lost at once.
//
// On disk, one folder per deletion: <trash>/<name>/entry.json, and the removed files
// under <trash>/<name>/data/, at their path in the data folder. The app (Rust), the
// command and `todoom serve` (Node) write and read the same layout; the rules below
// are shared by the page and the command, and mirrored in local_trash.rs.

/** How long a deletion stays in the local trash. */
export const TRASH_KEEP_DAYS = 30;

/** The local trash's size limit: past it, the oldest deletions go first (the latest always stays). */
export const MAX_TRASH_BYTES = 1024 * 1024 * 1024;

/** The longest label kept with a deletion. */
export const MAX_TRASH_LABEL = 200;

export type TrashKind = "board" | "card" | "attachment" | "comment" | "files";

/** What entry.json holds. */
export interface TrashEntry {
  /** The folder's name: also how the deletion is restored. */
  name: string;
  kind: TrashKind;
  /** What was deleted, as said where it was deleted (« Tableau « Tightscope » », « TOD-12 : pièce jointe « plan.pdf » »). */
  label: string;
  boardId: string | null;
  cardId: string | null;
  deletedAt: string;
  /** Who deleted it: computer, then agent when there is one. */
  by: { host: string; agent?: string };
  /** The paths removed from the data folder, files or folders, with « / ». */
  paths: string[];
  /** Bytes kept for it. */
  size: number;
}

/** A deletion's name: its date, then a few random letters (2026-12-21_14-03-09_k3x9qa). No path in it. */
export function trashName(date = new Date(), random = Math.random().toString(36).slice(2, 8)): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  const time = `${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}`;
  return `${day}_${time}_${random.replace(/[^a-z0-9]/gi, "").slice(0, 12) || "x"}`;
}

export const isTrashName = (name: string) => name.length > 0 && name.length <= 80 && !name.startsWith(".") && /^[A-Za-z0-9_-]+$/.test(name);

const isId = (s: string | undefined): s is string => !!s && s.length <= 128 && /^[A-Za-z0-9_-]+$/.test(s);

/**
 * A path of the data folder the local trash may take and give back: under a board's
 * folder, each part a plain name (no « .. », no drive, no separator). Anything else
 * is never written back, whatever entry.json says.
 */
export function isTrashPath(rel: string): boolean {
  const parts = rel.split("/");
  if (parts[0] !== "boards" || !isId(parts[1])) return false;
  return parts.every((p) => p.length > 0 && p.length <= 160 && p !== "." && p !== ".." && !p.startsWith(".") && /^[A-Za-z0-9_. -]+$/.test(p));
}

/** What a removed path is, and the board and card it belongs to. */
export function trashKindOf(rel: string): { kind: TrashKind; boardId: string | null; cardId: string | null } {
  const [, board = null, kind, card = null, file] = rel.split("/");
  if (!kind) return { kind: "board", boardId: board, cardId: null };
  if (kind === "cards") return { kind: "card", boardId: board, cardId: card?.replace(/\.json$/, "") ?? null };
  if (kind === "archive") return { kind: "card", boardId: board, cardId: card };
  if (kind === "attachments" && file) return { kind: "attachment", boardId: board, cardId: card };
  if (kind === "comments" && file) return { kind: "comment", boardId: board, cardId: card };
  return { kind: "files", boardId: board, cardId: card };
}

/** The kind of a deletion of several paths: a card when its card file is among them. */
export function kindOfPaths(paths: string[]): TrashKind {
  const kinds = paths.map((p) => trashKindOf(p).kind);
  if (kinds.includes("board")) return "board";
  if (kinds.includes("card")) return "card";
  return kinds.every((k) => k === kinds[0]) ? (kinds[0] ?? "files") : "files";
}

export const clipLabel = (label: string) => {
  const flat = label.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TRASH_LABEL ? `${flat.slice(0, MAX_TRASH_LABEL - 1)}…` : flat;
};

/** entry.json read back, or null when it isn't one (hand-made, damaged): such a folder is listed nowhere. */
export function parseTrashEntry(name: string, json: string): TrashEntry | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isTrashName(name) || typeof raw !== "object" || raw === null) return null;
  const e = raw as Record<string, unknown>;
  const kinds: TrashKind[] = ["board", "card", "attachment", "comment", "files"];
  const by = e.by as Record<string, unknown> | undefined;
  if (
    !kinds.includes(e.kind as TrashKind) ||
    typeof e.label !== "string" ||
    typeof e.deletedAt !== "string" ||
    Number.isNaN(Date.parse(e.deletedAt)) ||
    !Array.isArray(e.paths) ||
    !e.paths.length ||
    !e.paths.every((p) => typeof p === "string" && isTrashPath(p)) ||
    typeof by?.host !== "string"
  )
    return null;
  return {
    name,
    kind: e.kind as TrashKind,
    label: clipLabel(e.label),
    boardId: isId(e.boardId as string) ? (e.boardId as string) : null,
    cardId: isId(e.cardId as string) ? (e.cardId as string) : null,
    deletedAt: e.deletedAt,
    by: typeof by.agent === "string" ? { host: by.host, agent: by.agent } : { host: by.host },
    paths: e.paths as string[],
    size: typeof e.size === "number" && e.size >= 0 ? e.size : 0,
  };
}

/**
 * The deletions to drop: older than TRASH_KEEP_DAYS, then the oldest while the trash
 * is over MAX_TRASH_BYTES. The latest one always stays, even alone over the limit.
 */
export function trashToPrune(entries: Pick<TrashEntry, "name" | "deletedAt" | "size">[], now = Date.now(), maxBytes = MAX_TRASH_BYTES): string[] {
  const newestFirst = [...entries].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.name.localeCompare(a.name));
  const limit = now - TRASH_KEEP_DAYS * 24 * 3600 * 1000;
  const drop: string[] = [];
  let total = 0;
  newestFirst.forEach((e, i) => {
    total += e.size;
    if (i > 0 && (Date.parse(e.deletedAt) < limit || total > maxBytes)) drop.push(e.name);
  });
  return drop;
}

/** The day a deletion leaves the trash. */
export const trashExpiry = (deletedAt: string) => new Date(Date.parse(deletedAt) + TRASH_KEEP_DAYS * 24 * 3600 * 1000);
