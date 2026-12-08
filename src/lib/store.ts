import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Backend, FileEntry, Loaded } from "./backend";
import type { AgentStatus, AppSettings, Attachment, Board, Card, CardComment, Claim, HistoryEvent, LinkType, Presence } from "../types";
import { nextUpdatedAt, now, reorder, uid, validDue } from "./utils";
import { cardFileId, isBoardFile, isNewerFile } from "./conflicts";
import { agentProblem, attachmentProblem, boardInfoProblem, boardProblem, cardProblem, commentProblem, historyProblem, settingsProblem, type IssueReason } from "./validate";
import { capped, changesBetween, commentPath, commentsDir, eventsFor, historyDir, historyPath, writerName } from "./activity";
import { t } from "./i18n";
import { inverseOf, isDoneName, withLink, withoutLink } from "./links";
import type { ImportedBoard } from "./importer";
import { newClaim } from "./claim";
import { boardSetup, DEFAULT_TEMPLATE, fromSetup, type BoardTemplate } from "./templates";
import { duplicateOf, mapByName } from "./transfer";
import { nextNumber } from "./shortid";
import { writeOver } from "./writeOver";
import { attachmentFilePath, attachmentMetaPath, attachmentsDir, MAX_ATTACHMENT_BYTES, storedName } from "./attachments";
import { forgetDeleted, rememberDeleted, takeDeleted } from "./deletedCards";
import { readAsBase64 } from "./fileData";
import { follow, returned, undoPlan, withEntry, type Deleted, type UndoEntry, type UndoGroup } from "./undo";
import { archiveDir, followsCard, type ColdData } from "./coldStorage";
import { emptyInfo, infoPath, writeSection, type BoardInfo, type InfoSection } from "./boardInfo";

/** How many actions can be undone, one after the other. */
const UNDO_DEPTH = 30;

/** A file of the data folder that couldn't be loaded, and why. */
export interface FileIssue {
  path: string;
  reason: IssueReason;
}

export interface Data {
  boards: Board[];
  cards: Record<string, Card[]>;
  presence: Presence[];
  settings: AppSettings;
  issues: FileIssue[];
  /** Comments by card id, oldest first. */
  comments: Record<string, CardComment[]>;
  /** History by card id, then by writer (a computer or a tool). */
  history: Record<string, Record<string, HistoryEvent[]>>;
  /** Agents watching each board, by board id. */
  agents: Record<string, AgentStatus[]>;
  /** Attached files by card id, oldest first. */
  attachments: Record<string, Attachment[]>;
  /** Each board's project sheet (TOD-127), by board id; none for a board without one. */
  info: Record<string, BoardInfo>;
  /** Cards Drive left several files of (TOD-151). */
  conflicts: CardConflict[];
}

export interface CardConflict {
  /** « boards/<b>/cards/<id>.json », which must hold the newest version. */
  main: string;
  /** That version, when a copy holds it; null when `main` already does. */
  content: string | null;
  /** The other files, to put away once `main` is right. */
  copies: string[];
}

export type SyncStatus = "loading" | "synced" | "saving" | "error";

export const DEFAULT_SETTINGS: AppSettings = { background: null, backgroundDim: 0.45, language: null, updatedAt: "" };
const EMPTY: Data = { boards: [], cards: {}, presence: [], settings: DEFAULT_SETTINGS, issues: [], comments: {}, history: {}, agents: {}, attachments: {}, info: {}, conflicts: [] };
const SETTINGS_PATH = "settings.json";
// Safety net only: the folder watcher reports other machines' changes as they happen.
const POLL_MS = 120_000;
const HEARTBEAT_MS = 60_000;

const boardDir = (boardId: string) => `boards/${boardId}`;
const boardPath = (boardId: string) => `${boardDir(boardId)}/board.json`;
const cardPath = (c: Card) => `${boardDir(c.boardId)}/cards/${c.id}.json`;
const presencePath = (host: string) => `.presence/${host.replace(/[^\w-]/g, "_")}.json`;

// Fields this version doesn't know (written by a newer one, or a script) are kept as they are,
// so saving the item doesn't erase them.
function normalizeBoard(raw: Partial<Board>): Board {
  return {
    ...raw,
    id: raw.id!,
    name: raw.name ?? t("board.untitled"),
    ...(raw.key ? { key: raw.key } : {}),
    ...(raw.description ? { description: raw.description } : {}),
    columns: raw.columns ?? [],
    labels: raw.labels ?? [],
    ...(raw.priorities ? { priorities: raw.priorities } : {}),
    ...(typeof raw.order === "number" ? { order: raw.order } : {}),
    archivedAt: raw.archivedAt ?? null,
    createdAt: raw.createdAt ?? now(),
    updatedAt: raw.updatedAt ?? "",
  };
}

/** Boards without an order (older files) come last, oldest first. */
function sortBoards(boards: Board[]): Board[] {
  return [...boards].sort(
    (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.createdAt.localeCompare(b.createdAt),
  );
}

function normalizeCard(raw: Partial<Card>, boardId: string): Card {
  return {
    ...raw,
    id: raw.id!,
    ...(typeof raw.number === "number" ? { number: raw.number } : {}),
    boardId,
    columnId: raw.columnId ?? "",
    order: typeof raw.order === "number" ? raw.order : 0,
    title: raw.title ?? "",
    description: raw.description ?? "",
    labels: raw.labels ?? [],
    priority: raw.priority ?? null,
    due: validDue(raw.due),
    checklist: raw.checklist ?? [],
    // Kept whatever their type: one from a newer version is ignored where links count, not lost.
    links: raw.links ?? [],
    branch: raw.branch ?? null,
    mergeRequest: raw.mergeRequest ?? null,
    claimedBy: raw.claimedBy ?? null,
    archivedAt: raw.archivedAt ?? null,
    createdAt: raw.createdAt ?? now(),
    updatedAt: raw.updatedAt ?? "",
  };
}

type Kind = "board" | "card" | "settings" | "presence" | "comment" | "history" | "agent" | "attachment" | "info";

/** Which kind of Todoom file a path is, or null for files Todoom doesn't own. */
function kindOf(parts: string[]): Kind | null {
  if (parts[0] === ".presence") return "presence";
  // Also matches Drive conflict copies such as "settings (1).json" or "board (1).json".
  if (parts.length === 1 && parts[0].startsWith("settings")) return "settings";
  if (parts[0] !== "boards") return null;
  if (parts.length === 3 && parts[2].startsWith("board")) return "board";
  // The project sheet, and its Drive conflict copies (« info (1).json »).
  if (parts.length === 3 && parts[2].startsWith("info")) return "info";
  if (parts.length === 4 && parts[2] === "cards") return "card";
  if (parts.length === 4 && parts[2] === "agents") return "agent";
  if (parts.length === 5 && parts[2] === "comments") return "comment";
  if (parts.length === 5 && parts[2] === "history") return "history";
  if (parts.length === 5 && parts[2] === "attachments" && parts[4].endsWith(".json")) return "attachment";
  return null;
}

/**
 * The cards and boards read last, by path: a file with the same content gives the
 * same object, so a change to one card doesn't check and redraw all the others
 * (TOD-158). They are never changed in place.
 */
const lastRead = new Map<string, { content: string; value: unknown }>();

/**
 * Turns the folder listing into app state. Drive conflict copies such as
 * "board (1).json" carry the same id, so the most recently updated one wins.
 * Files that can't be used are listed in `issues` rather than dropped silently.
 */
export function parse(files: FileEntry[], pending: string[] = [], tooBig: { path: string; size: number }[] = []): Data {
  // Boards whose file Google Drive is still downloading: their cards wait silently.
  const boardPending = new Set(pending.filter((p) => /^boards\/[^/]+\/board\.json$/.test(p)).map((p) => p.split("/")[1]));
  const boards = new Map<string, Board>();
  const cards = new Map<string, { card: Card; path: string }>();
  const filesOfCard = new Map<string, { name: string; path: string; content: string; updatedAt: string }[]>();
  const presence: Presence[] = [];
  const issues: FileIssue[] = [];
  // Too big to be read (see MAX_DATA_FILE_BYTES): listed as ignored, never overwritten.
  for (const big of tooBig) issues.push({ path: big.path, reason: { code: "too_big", size: big.size } });
  let settings = DEFAULT_SETTINGS;
  const comments = new Map<string, CardComment>();
  // Indexed by ids read from the files: no prototype, so an id such as
  // « __proto__ » or « constructor » is a key like any other.
  const history: Data["history"] = Object.create(null);
  const agents: Data["agents"] = Object.create(null);
  const attachments = new Map<string, Attachment>();
  const info: Data["info"] = Object.create(null);

  for (const file of files) {
    const parts = file.path.split("/");
    const kind = kindOf(parts);
    if (!kind) continue;
    const known = lastRead.get(file.path);
    const same = known?.content === file.content ? known.value : undefined;
    let raw;
    try {
      raw = same ?? JSON.parse(file.content);
    } catch {
      // Heartbeats are rewritten every minute; a half-synced one isn't worth a warning.
      if (kind !== "presence") issues.push({ path: file.path, reason: { code: "invalid_json" } });
      continue;
    }
    if (kind === "presence") {
      if (raw?.host && raw?.at) presence.push(raw);
      continue;
    }
    const why = same
      ? null
      : kind === "card"
        ? cardProblem(raw)
        : kind === "board"
          ? boardProblem(raw)
          : kind === "comment"
            ? commentProblem(raw)
            : kind === "history"
              ? historyProblem(raw)
              : kind === "agent"
                ? agentProblem(raw)
                : kind === "attachment"
                  ? attachmentProblem(raw)
                  : kind === "info"
                    ? (boardInfoProblem(raw) ?? (raw.boardId !== parts[1] ? { code: "bad_field" as const, field: "boardId" } : null))
                    : settingsProblem(raw);
    if (why) {
      issues.push({ path: file.path, reason: why });
      continue;
    }
    if (kind === "comment") {
      // A Drive conflict copy of a comment is the same comment.
      comments.set(raw.id, raw as CardComment);
      continue;
    }
    if (kind === "attachment") {
      attachments.set(raw.id, raw as Attachment);
      continue;
    }
    if (kind === "info") {
      // A Drive conflict copy of the sheet: the one written last wins.
      const sheet = raw as BoardInfo;
      const prev = info[sheet.boardId];
      if (!prev || (sheet.updatedAt ?? "") > (prev.updatedAt ?? "")) info[sheet.boardId] = sheet;
      continue;
    }
    if (kind === "agent") {
      // Several agents, one file each; a Drive conflict copy is the same agent: keep the freshest.
      const list = (agents[parts[1]] ??= []);
      const status = raw as AgentStatus;
      const same = list.findIndex((a) => a.host === status.host && a.agent === status.agent);
      if (same < 0) list.push(status);
      else if (status.heartbeat > list[same].heartbeat) list[same] = status;
      continue;
    }
    if (kind === "history") {
      const file = raw as { cardId: string; writer: string; events?: HistoryEvent[] };
      const events = file.events ?? [];
      const forCard = (history[file.cardId] ??= Object.create(null) as Record<string, HistoryEvent[]>);
      // A conflict copy of a writer's file: keep the longer one, history only grows.
      if ((forCard[file.writer]?.length ?? -1) < events.length) forCard[file.writer] = events;
      continue;
    }
    if (kind === "settings") {
      const s = { ...DEFAULT_SETTINGS, ...raw } as AppSettings;
      if (s.updatedAt > settings.updatedAt) settings = s;
    } else if (kind === "board") {
      // Only board.json and its conflict copies, in the folder of that very board.
      if (!isBoardFile(parts[2]) || raw.id !== parts[1]) {
        issues.push({ path: file.path, reason: { code: "bad_field", field: "id" } });
        continue;
      }
      const board = (same as Board | undefined) ?? normalizeBoard(raw);
      lastRead.set(file.path, { content: file.content, value: board });
      const prev = boards.get(board.id);
      if (!prev || board.updatedAt > prev.updatedAt) boards.set(board.id, board);
    } else {
      // A card is a file named after it, in its own board's folder (TOD-151).
      const wrong = cardFileId(parts[3]) !== raw.id ? "id" : typeof raw.boardId === "string" && raw.boardId !== parts[1] ? "boardId" : null;
      if (wrong) {
        issues.push({ path: file.path, reason: { code: "bad_field", field: wrong } });
        continue;
      }
      const card = (same as Card | undefined) ?? normalizeCard(raw, parts[1]);
      lastRead.set(file.path, { content: file.content, value: card });
      const where = `${parts[1]}/${card.id}`;
      const found = { name: parts[3], path: file.path, content: file.content, updatedAt: card.updatedAt };
      (filesOfCard.get(where) ?? filesOfCard.set(where, []).get(where)!).push(found);
      const prev = cards.get(card.id);
      if (!prev || isNewerFile(found, { name: prev.path.split("/")[3], updatedAt: prev.card.updatedAt })) cards.set(card.id, { card, path: file.path });
    }
  }

  // Where Drive left several files for one card: the app merges and tidies them.
  const conflicts: CardConflict[] = [];
  for (const [where, list] of filesOfCard) {
    const [boardId, cardId] = where.split("/");
    const main = `boards/${boardId}/cards/${cardId}.json`;
    const winner = list.reduce((a, b) => (isNewerFile(b, a) ? b : a));
    const copies = list.filter((f) => f.path !== main).map((f) => f.path);
    if (copies.length) conflicts.push({ main, content: winner.path === main ? null : winner.content, copies });
  }

  const byBoard: Record<string, Card[]> = {};
  for (const board of boards.values()) byBoard[board.id] = [];
  for (const { card, path } of cards.values()) {
    const board = boards.get(card.boardId);
    if (!board) {
      if (!boardPending.has(card.boardId)) issues.push({ path, reason: { code: "missing_board" } });
      continue;
    }
    byBoard[card.boardId].push(card);
    if (!card.archivedAt && !board.columns.some((c) => c.id === card.columnId)) {
      issues.push({ path, reason: { code: "unknown_column" } });
    }
  }

  return {
    boards: sortBoards([...boards.values()]),
    cards: byBoard,
    presence,
    settings,
    issues: issues.sort((a, b) => a.path.localeCompare(b.path)),
    comments: groupComments([...comments.values()]),
    history,
    agents,
    attachments: groupAttachments([...attachments.values()]),
    info,
    conflicts,
  };
}

function groupAttachments(list: Attachment[]): Record<string, Attachment[]> {
  const out: Record<string, Attachment[]> = Object.create(null);
  for (const a of list.sort((x, y) => x.createdAt.localeCompare(y.createdAt))) (out[a.cardId] ??= []).push(a);
  return out;
}

function groupComments(list: CardComment[]): Record<string, CardComment[]> {
  const out: Record<string, CardComment[]> = Object.create(null);
  for (const c of list.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) (out[c.cardId] ??= []).push(c);
  return out;
}

/**
 * Files rewritten every minute whatever happens: the computers' presence and the
 * agents' status (is_heartbeat in data.rs). They don't count in the load's revision.
 */
export function isHeartbeat(path: string): boolean {
  const kind = kindOf(path.split("/"));
  return kind === "presence" || kind === "agent";
}

/**
 * The data after a read of the folder. When only heartbeats changed (`unchanged`),
 * the rest is kept as it was, the same objects, so nothing is checked or drawn again.
 */
export function afterLoad(prev: Data, loaded: Loaded, queue: ReadonlyMap<string, PendingOp>): Data {
  const { files, pending, tooBig, unchanged } = loaded;
  if (!unchanged) return parse(overlay(files, queue), pending, tooBig);
  const beats = parse(files.filter((f) => isHeartbeat(f.path)));
  return {
    ...prev,
    presence: beats.presence,
    agents: beats.agents,
    issues: [...prev.issues.filter((i) => !isHeartbeat(i.path)), ...beats.issues].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

/** A change not yet confirmed on disk: the latest content wanted for a path, or its removal. */
/** Whether a removal still waits for files that must be written first (TOD-156). */
export const waits = (op: PendingOp, queue: ReadonlyMap<string, PendingOp>) => op.kind === "remove" && !!op.after?.some((p) => queue.has(p));

export type PendingOp =
  /** `base`: the file this change was made from (see writeOver.ts). */
  | { kind: "write"; content: string; base?: string }
  /** `after`: files that must be written first (a move to another board); while one waits, so does this. */
  | { kind: "remove"; after?: string[] }
  /** A card and what follows it moved to its board's archive, or back from it (TOD-122). */
  | { kind: "move"; boardId: string; cardId: string; back: boolean };

/** The queue's key of a card's move: never a file's path, so it doesn't stand for the card's write. */
const movePath = (boardId: string, cardId: string, back: boolean) => `${archiveDir(boardId, cardId)}/${back ? "back" : "away"}`;

/** A queued change whose last attempt failed. */
export interface WriteFailure {
  path: string;
  error: string;
}

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** A load taking longer than this is said to be slow. */
const SLOW_LOAD_MS = 8_000;
/** While files are pending, the folder is loaded again this often. */
const PENDING_RETRY_MS = 3_000;

export { expiredBoards, purgeDate, TRASH_DAYS } from "./trash";

/** The card or board id a data file belongs to, or null for other files. */
export function idOfPath(path: string): string | null {
  const m = path.match(/^boards\/([^/]+)(?:\/board\.json|\/cards\/([^/]+)\.json)?$/);
  return m ? (m[2] ?? m[1]) : null;
}

/**
 * The folder as it will be once the queued changes are written. Reloads use it
 * so that a change the disk refused stays on screen instead of reverting.
 */
export function overlay(files: FileEntry[], queue: ReadonlyMap<string, PendingOp>): FileEntry[] {
  const out = new Map(files.map((f) => [f.path, f.content]));
  for (const [path, op] of queue) {
    if (op.kind === "write") {
      out.set(path, op.content);
    } else if (op.kind === "remove") {
      for (const p of [...out.keys()]) if (p === path || p.startsWith(path + "/")) out.delete(p);
    } else if (!op.back) {
      // Gone to the archive: no longer part of the folder read.
      for (const p of [...out.keys()]) if (followsCard(p, op.boardId, op.cardId)) out.delete(p);
    }
  }
  return [...out].map(([path, content]) => ({ path, content }));
}

/** Told of every read of the data folder: what was shown before, what was read, and whether the previous read was complete. */
export type OnLoaded = (prev: Data, next: Data, prevComplete: boolean) => void;

export function useTodoom(backend: Backend, onLoaded?: OnLoaded) {
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  // Whether the last read had every file; the first read has nothing to compare to.
  const lastComplete = useRef(false);
  const [data, setData] = useState<Data>(EMPTY);
  const [status, setStatus] = useState<SyncStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState("");
  // Files Google Drive hasn't downloaded yet; while there are some, the data is incomplete.
  const [pending, setPending] = useState<string[]>([]);
  // The folder has been slow to answer: said instead of an endless « loading ».
  const [slow, setSlow] = useState(false);
  const pendingTimer = useRef<number | undefined>(undefined);
  // Read by the actions, which don't change between renders.
  const hostRef = useRef("");
  hostRef.current = host;
  const dataRef = useRef(data);
  dataRef.current = data;
  // The last version of each card saved here, newer than `data` until it re-renders.
  const lastSaved = useRef(new Map<string, Card>());
  // Changes waiting for the disk, by path; only the latest change of a path is kept.
  const queue = useRef(new Map<string, PendingOp>());
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const [failures, setFailures] = useState<WriteFailure[]>([]);
  const [nextRetry, setNextRetry] = useState<number | null>(null);
  const flushing = useRef(false);
  const flushAgain = useRef(false);
  /** The change being written now. */
  const writing = useRef<PendingOp | null>(null);
  /** A reload asked while writing: done once the queue is through. */
  const reloadAsked = useRef(false);
  const retryTimer = useRef<number | undefined>(undefined);
  const attempt = useRef(0);
  // Undo (see undo.ts): the user's last actions; changes made in one go (a drag
  // rewriting several cards) are one action. Automatic changes aren't kept.
  const journal = useRef<UndoGroup[]>([]);
  const openGroup = useRef<UndoGroup | null>(null);
  // Redo (TOD-165): what each undo wrote, so that it can be undone in turn.
  const redoable = useRef<UndoGroup[]>([]);
  const capture = useRef<UndoGroup | null>(null);
  const tracking = useRef(true);
  const groupSeq = useRef(0);
  const [lastAction, setLastAction] = useState<UndoGroup | null>(null);

  // The revision of the data shown (see afterLoad): set only once that data is in place.
  const revision = useRef<string | undefined>(undefined);
  /** Reads the folder again; false when it didn't (a write in progress, an error). */
  const reload = useCallback(async (): Promise<boolean> => {
    // A reload racing a write in progress could briefly resurrect the old state.
    if (flushing.current) {
      reloadAsked.current = true;
      return false;
    }
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    try {
      const loaded = await backend.loadAll(revision.current);
      if (flushing.current) {
        reloadAsked.current = true;
        return false;
      }
      const { pending } = loaded;
      const prev = dataRef.current;
      const next = afterLoad(prev, loaded, queue.current);
      const prevComplete = lastComplete.current;
      lastComplete.current = pending.length === 0;
      dataRef.current = next;
      revision.current = loaded.revision;
      setData(next);
      try {
        onLoadedRef.current?.(prev, next, prevComplete);
      } catch {
        /* a listener failing must not break loading */
      }
      setPending(pending);
      setError(null);
      setStatus(queue.current.size ? "error" : "synced");
      // Loads again shortly while Drive downloads the rest.
      clearTimeout(pendingTimer.current);
      if (pending.length) pendingTimer.current = window.setTimeout(() => reloadRef.current(), PENDING_RETRY_MS);
      return true;
    } catch (e) {
      setStatus("error");
      setError(String(e));
      return false;
    } finally {
      clearTimeout(slowTimer);
      setSlow(false);
    }
  }, [backend]);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  /** Writes the queued changes in order; failed ones stay queued and are retried later. */
  const flush = useCallback(async (): Promise<void> => {
    if (flushing.current) {
      flushAgain.current = true;
      return;
    }
    flushing.current = true;
    clearTimeout(retryTimer.current);
    setStatus("saving");
    const failed: WriteFailure[] = [];
    try {
      for (const [path, op] of [...queue.current]) {
        if (waits(op, queue.current)) continue;
        try {
          writing.current = op;
          // Merged with what the disk had: read again to show it.
          if (op.kind === "write") reloadAsked.current = (await writeOver(backend, path, op.content, op.base)) || reloadAsked.current;
          else if (op.kind === "remove") await backend.remove(path);
          else await backend.archiveCardFiles(op.boardId, op.cardId, op.back);
          // A newer change of the same path queued meanwhile stays for the next round.
          if (queue.current.get(path) === op) queue.current.delete(path);
        } catch (e) {
          failed.push({ path, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } finally {
      writing.current = null;
      flushing.current = false;
    }
    setUnsaved([...queue.current.keys()]);
    setFailures(failed);
    if (flushAgain.current) {
      flushAgain.current = false;
      return flush();
    }
    if (failed.length) {
      const delay = RETRY_DELAYS_MS[Math.min(attempt.current++, RETRY_DELAYS_MS.length - 1)];
      retryTimer.current = window.setTimeout(flush, delay);
      setNextRetry(Date.now() + delay);
      setStatus("error");
    } else {
      attempt.current = 0;
      setNextRetry(null);
      setStatus("synced");
      if (reloadAsked.current) {
        reloadAsked.current = false;
        void reloadRef.current();
      }
    }
  }, [backend]);

  const enqueue = useCallback(
    (path: string, op: PendingOp) => {
      if (op.kind === "remove") {
        // Writes inside a removed board are moot.
        for (const p of [...queue.current.keys()]) if (p.startsWith(path + "/")) queue.current.delete(p);
      }
      const waiting = queue.current.get(path);
      if (op.kind === "write" && waiting?.kind === "write") {
        // Still to be written: the disk is where it was. Being written now: the disk will have it.
        op = { ...op, base: waiting === writing.current ? waiting.content : waiting.base };
      }
      queue.current.set(path, op);
      setUnsaved([...queue.current.keys()]);
      void flush();
    },
    [flush],
  );

  // Files left by cards deleted before the app was last closed, once the folder is read in full.
  const swept = useRef(false);
  useEffect(() => {
    if (swept.current || status !== "synced" || pending.length) return;
    swept.current = true;
    for (const { boardId, cardId } of takeDeleted(data.cards)) enqueue(attachmentsDir(boardId, cardId), { kind: "remove" });
  }, [status, pending, data.cards, enqueue]);

  /** Retries now, skipping the wait; resolves once the attempt is over. */
  const retryNow = useCallback(() => {
    attempt.current = 0;
    return flush();
  }, [flush]);

  useEffect(() => () => clearTimeout(retryTimer.current), []);

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(reload, 300);
    };
    reload();
    const unlisten = backend.onChange(schedule);
    const poll = window.setInterval(reload, POLL_MS);
    window.addEventListener("focus", schedule);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("focus", schedule);
      unlisten.then((off) => off());
    };
  }, [backend, reload]);

  useEffect(() => {
    let name = "";
    const beat = async () => {
      name ||= await backend.hostname();
      setHost(name);
      await backend.write(presencePath(name), JSON.stringify({ host: name, at: now() })).catch(() => {});
    };
    beat();
    const timer = window.setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [backend]);

  /** `before`: the file's content the change was made from, when it was made from one. */
  const writeJson = useCallback(
    (path: string, value: unknown, before?: unknown) =>
      enqueue(path, { kind: "write", content: JSON.stringify(value, null, 2), base: before === undefined ? undefined : JSON.stringify(before) }),
    [enqueue],
  );
  const removePath = useCallback((path: string, after?: string[]) => enqueue(path, { kind: "remove", after }), [enqueue]);

  const actions = useMemo(() => {
    /** Adds what changed to this computer's history file of the card; `agent` signs what the app did on its own. */
    const recordHistory = (prev: Card | undefined, next: Card, agent?: string) => {
      const board = dataRef.current.boards.find((b) => b.id === next.boardId);
      if (!board || !hostRef.current) return;
      appendHistory(next, eventsFor(changesBetween(prev, next, board), { host: hostRef.current, ...(agent ? { agent } : {}) }));
    };

    /** Adds events to this computer's history file of the card, where the card is now. */
    const appendHistory = (next: Card, events: HistoryEvent[]) => {
      if (!events.length || !hostRef.current) return;
      const writer = writerName(hostRef.current);
      const all = capped([...(dataRef.current.history[next.id]?.[writer] ?? []), ...events]);
      dataRef.current = {
        ...dataRef.current,
        history: { ...dataRef.current.history, [next.id]: { ...dataRef.current.history[next.id], [writer]: all } },
      };
      setData((d) => ({ ...d, history: { ...d.history, [next.id]: { ...d.history[next.id], [writer]: all } } }));
      writeJson(historyPath(next.boardId, next.id, writer), { cardId: next.id, writer, events: all });
    };

    /** The card as it is now: saved here last, or read from the folder. */
    const currentCard = (id: string, boardId: string): Card | undefined => {
      const fromData = (dataRef.current.cards[boardId] ?? []).find((c) => c.id === id);
      const fromHere = lastSaved.current.get(id);
      return fromHere && fromHere.boardId === boardId && (!fromData || fromHere.updatedAt >= fromData.updatedAt) ? fromHere : fromData;
    };

    /** The attachments of deleted cards stay on disk while the deletion can be undone. */
    const forget = (group: UndoGroup) => {
      for (const e of group.entries) {
        if (e.kind !== "card" || e.after || !e.before) continue;
        removePath(attachmentsDir(e.before.boardId, e.id));
        forgetDeleted(e.id);
      }
    };

    /** Keeps a change of the user's in the current action, for undo. */
    const track = (entry: UndoEntry, deleted?: Deleted) => {
      if (capture.current) {
        capture.current.entries = withEntry(capture.current.entries, entry);
        if (deleted) capture.current.deleted[entry.id] = deleted;
      }
      if (!tracking.current) {
        // A change that isn't the user's (a number given to a new card, an undo).
        follow([...journal.current, openGroup.current].filter((g): g is UndoGroup => !!g), entry);
        follow(redoable.current, entry);
        return;
      }
      let group = openGroup.current;
      if (!group) {
        const opened: UndoGroup = { id: ++groupSeq.current, entries: [], deleted: {} };
        group = openGroup.current = opened;
        // What happens in this task is one action; it closes once the task is over.
        window.setTimeout(() => {
          openGroup.current = null;
          if (!opened.entries.length) return;
          // A new action: what was undone can no longer be done again.
          redoable.current.forEach(forget);
          redoable.current = [];
          const all = [...journal.current, opened];
          all.slice(0, Math.max(0, all.length - UNDO_DEPTH)).forEach(forget);
          journal.current = all.slice(-UNDO_DEPTH);
          setLastAction(opened);
        }, 0);
      }
      group.entries = withEntry(group.entries, entry);
      if (deleted) group.deleted[entry.id] = deleted;
    };

    /** Writes a card; `agent` signs its history when the app did it on its own (« Todoom »). */
    const saveCard = (card: Card, agent?: string) => {
      const prev = currentCard(card.id, card.boardId);
      const saved = { ...card, updatedAt: nextUpdatedAt(card.updatedAt) };
      lastSaved.current.set(saved.id, saved);
      track({ kind: "card", id: saved.id, before: prev ?? null, after: saved });
      recordHistory(prev, saved, agent);
      setData((d) => {
        const list = d.cards[saved.boardId] ?? [];
        const exists = list.some((c) => c.id === saved.id);
        const next = exists ? list.map((c) => (c.id === saved.id ? saved : c)) : [...list, saved];
        return { ...d, cards: { ...d.cards, [saved.boardId]: next } };
      });
      writeJson(cardPath(saved), saved, prev);
    };

    const deleteCard = (card: Card) => {
      const d = dataRef.current;
      const undoable = tracking.current || !!capture.current;
      track({ kind: "card", id: card.id, before: currentCard(card.id, card.boardId) ?? card, after: null }, { comments: d.comments[card.id] ?? [], history: d.history[card.id] ?? {} });
      lastSaved.current.delete(card.id);
      setData((s) => ({
        ...s,
        cards: { ...s.cards, [card.boardId]: (s.cards[card.boardId] ?? []).filter((c) => c.id !== card.id) },
      }));
      removePath(cardPath(card));
      removePath(commentsDir(card.boardId, card.id));
      removePath(historyDir(card.boardId, card.id));
      // Attached files can't be written back from memory: kept until the deletion can't be undone.
      if (undoable) rememberDeleted(card.boardId, card.id);
      else removePath(attachmentsDir(card.boardId, card.id));
    };

    /** Writes a deleted card back, with its comments and history, as it was. */
    const recreateCard = (card: Card, extra: Deleted | undefined) => {
      forgetDeleted(card.id);
      const saved = { ...card, updatedAt: nextUpdatedAt(card.updatedAt) };
      const comments = extra?.comments ?? [];
      const history = extra?.history ?? {};
      lastSaved.current.set(saved.id, saved);
      dataRef.current = {
        ...dataRef.current,
        comments: { ...dataRef.current.comments, [card.id]: comments },
        history: { ...dataRef.current.history, [card.id]: history },
      };
      setData((d) => ({
        ...d,
        cards: { ...d.cards, [saved.boardId]: [...(d.cards[saved.boardId] ?? []).filter((c) => c.id !== saved.id), saved] },
        comments: { ...d.comments, [card.id]: comments },
        history: { ...d.history, [card.id]: history },
      }));
      for (const c of comments) writeJson(commentPath(c, card.boardId), c);
      for (const [writer, events] of Object.entries(history)) writeJson(historyPath(card.boardId, card.id, writer), { cardId: card.id, writer, events });
      writeJson(cardPath(saved), saved);
      track({ kind: "card", id: saved.id, before: null, after: saved });
    };

    /**
     * Writes `moved` (a card of the board `from`, now on another board) in its new
     * board, with its attachments, comments and history, then removes it from
     * `from`: a move to another board, and its undo (TOD-104).
     */
    const relocate = async (card: Card, from: Board, moved: Card) => {
      const d = dataRef.current;
      const target = d.boards.find((b) => b.id === moved.boardId);
      if (!target) throw new Error(`board ${moved.boardId} not found`);
      // Attached files first: they are the only part that can fail (size, disk).
      for (const a of d.attachments[card.id] ?? []) {
        const data = await backend.readAttachment(attachmentFilePath(a, from.id));
        await backend.writeAttachment(attachmentFilePath(a, target.id), data);
        writeJson(attachmentMetaPath(a, target.id), a);
      }
      setData((s) => ({
        ...s,
        cards: {
          ...s.cards,
          [from.id]: (s.cards[from.id] ?? []).filter((c) => c.id !== card.id),
          [target.id]: [...(s.cards[target.id] ?? []).filter((c) => c.id !== card.id), moved],
        },
      }));
      lastSaved.current.set(moved.id, moved);
      // The card first: cut short, it is on both boards, never on none.
      writeJson(cardPath(moved), moved);
      for (const c of d.comments[card.id] ?? []) writeJson(commentPath(c, target.id), c);
      for (const [writer, events] of Object.entries(d.history[card.id] ?? {})) {
        writeJson(historyPath(target.id, card.id, writer), { cardId: card.id, writer, events });
      }
      const column = (b: Board, id: string) => b.columns.find((c) => c.id === id)?.name ?? "?";
      appendHistory(moved, [
        {
          at: now(),
          by: { host: hostRef.current },
          field: "board",
          from: `${from.name} / ${column(from, card.columnId)}`,
          to: `${target.name} / ${column(target, moved.columnId)}`,
        },
      ]);

      // The old files go only once the new ones are written.
      const written = [
        cardPath(moved),
        ...(d.comments[card.id] ?? []).map((c) => commentPath(c, target.id)),
        ...Object.keys(dataRef.current.history[card.id] ?? {}).map((writer) => historyPath(target.id, card.id, writer)),
        ...(d.attachments[card.id] ?? []).map((a) => attachmentMetaPath(a, target.id)),
      ];
      for (const old of [cardPath(card), commentsDir(from.id, card.id), historyDir(from.id, card.id), attachmentsDir(from.id, card.id)]) {
        removePath(old, written);
      }
    };

    /** Puts the card back at the bottom of its column, or of the first column if its own was deleted. */
    const restoreCard = (board: Board, card: Card, cards: Card[]) => {
      const columnId = board.columns.some((c) => c.id === card.columnId) ? card.columnId : board.columns[0]?.id;
      if (!columnId) return;
      const last = cards
        .filter((c) => c.columnId === columnId && !c.archivedAt)
        .reduce((m, c) => Math.max(m, c.order), -1);
      saveCard({ ...card, columnId, order: last + 1, archivedAt: null });
    };

    /** Moves a card's files to or from the archive, after the changes queued before (TOD-122). */
    const queueMove = (boardId: string, cardId: string, back: boolean) => {
      queue.current.delete(movePath(boardId, cardId, !back));
      enqueue(movePath(boardId, cardId, back), { kind: "move", boardId, cardId, back });
    };

    /**
     * Writes one section of a board's project sheet (TOD-127), signed by this
     * computer and dated, as the todoom command does: the fields given replace
     * those there, null removes one.
     */
    const saveBoardInfo = (boardId: string, section: InfoSection, fields: Record<string, unknown>) => {
      if (!hostRef.current) return;
      const before = dataRef.current.info[boardId] ?? emptyInfo(boardId);
      const next: BoardInfo = {
        ...writeSection(before, section, fields, { host: hostRef.current }, now()),
        updatedAt: nextUpdatedAt(before.updatedAt),
      };
      if (boardInfoProblem(next)) return;
      // At once in dataRef too: two sections written in a row both stay.
      const add = (d: Data): Data => ({ ...d, info: { ...d.info, [boardId]: next } });
      dataRef.current = add(dataRef.current);
      setData(add);
      writeJson(infoPath(boardId), next, before.updatedAt ? before : undefined);
    };

    const saveBoard = (board: Board) => {
      const before = dataRef.current.boards.find((b) => b.id === board.id);
      const saved = { ...board, updatedAt: nextUpdatedAt(board.updatedAt) };
      if (before) track({ kind: "board", id: saved.id, before, after: saved });
      setData((d) => ({ ...d, boards: sortBoards(d.boards.map((b) => (b.id === saved.id ? saved : b))) }));
      writeJson(boardPath(saved.id), saved, before);
    };

    /** Writes a group's « before » back, and returns what that wrote, itself a group to revert. */
    const revert = (group: UndoGroup): { written: UndoGroup; stale: number } => {
      const boardOf = (id: string) => dataRef.current.boards.find((b) => b.id === id);
      const cardOf = (id: string) => {
        const entry = group.entries.find((e) => (e.kind === "card" || e.kind === "boardMove") && e.id === id) as Extract<UndoEntry, { kind: "card" | "boardMove" }> | undefined;
        const boardId = (entry?.after ?? entry?.before)?.boardId;
        return boardId ? currentCard(id, boardId) : undefined;
      };
      const plan = undoPlan(group, cardOf, boardOf);
      const written: UndoGroup = { id: ++groupSeq.current, entries: [], deleted: {} };
      tracking.current = false;
      capture.current = written;
      try {
        plan.boards.forEach(saveBoard);
        plan.save.forEach((card) => saveCard(card));
        plan.remove.forEach(deleteCard);
        for (const card of plan.recreate) recreateCard(card, group.deleted[card.id]);
        for (const { now: card, to } of plan.moveBack) {
          const from = boardOf(card.boardId)!;
          const back = returned(to, { ...card, updatedAt: nextUpdatedAt(card.updatedAt) }, dataRef.current.cards[to.boardId] ?? [], boardOf(to.boardId)?.archivedNumber);
          track({ kind: "boardMove", id: card.id, before: card, after: back, boardName: boardOf(to.boardId)!.name });
          // Attachments are read and written asynchronously: a failure there leaves the card where it is.
          relocate(card, from, back).catch((e) => console.error("undo: moving the card back failed", e));
        }
      } finally {
        tracking.current = true;
        capture.current = null;
      }
      return { written, stale: plan.stale };
    };

    return {
      saveCard,
      deleteCard,
      saveBoard,
      saveBoardInfo,
      /** A card as it is now: as last read, or as saved here since. */
      cardNow: (boardId: string, cardId: string) => currentCard(cardId, boardId),

      /**
       * Reads the folder again and gives the boards and cards as they are now, for a
       * change the app makes on its own after waiting (TOD-113); null when it couldn't.
       */
      async fresh(): Promise<{ boards: Board[]; cards: Record<string, Card[]> } | null> {
        if (!(await reloadRef.current())) return null;
        const d = dataRef.current;
        return { boards: d.boards, cards: d.cards };
      },

      /**
       * Merges Drive conflict copies (TOD-151): the newest version goes into <id>.json,
       * the other files are put away in the board's conflicts/ folder, none is lost.
       * A card with a change still to write waits; a failure is retried at the next load.
       */
      async settle(conflicts: CardConflict[]) {
        for (const c of conflicts) {
          if (queue.current.has(c.main)) continue;
          try {
            if (c.content !== null) await backend.write(c.main, c.content);
            for (const copy of c.copies) await backend.putAwayConflict(copy);
          } catch (e) {
            console.warn("conflict copy", c.main, e);
          }
        }
      },

      /** Runs changes that aren't the user's (numbering, routines, archiving): they can't be undone. */
      untracked(change: () => void) {
        const was = tracking.current;
        tracking.current = false;
        try {
          change();
        } finally {
          tracking.current = was;
        }
      },

      /**
       * Undoes the user's last action: writes back the cards and boards as they
       * were, except those changed since. Null when there is nothing to undo.
       */
      undo(): { group: UndoGroup; stale: number } | null {
        const group = journal.current.pop();
        if (!group) return null;
        const { written, stale } = revert(group);
        if (written.entries.length) redoable.current.push(written);
        setLastAction(journal.current[journal.current.length - 1] ?? null);
        return { group, stale };
      },

      /**
       * Does again what was just undone (TOD-165), with the same care: a card
       * changed since the undo is left alone. `group` is the action as redone.
       */
      redo(): { group: UndoGroup; stale: number } | null {
        const undone = redoable.current.pop();
        if (!undone) return null;
        const { written, stale } = revert(undone);
        if (written.entries.length) journal.current.push(written);
        setLastAction(journal.current[journal.current.length - 1] ?? null);
        return { group: written.entries.length ? written : undone, stale };
      },

      saveSettings(settings: AppSettings) {
        const saved = { ...settings, updatedAt: nextUpdatedAt(settings.updatedAt) };
        setData((d) => ({ ...d, settings: saved }));
        writeJson(SETTINGS_PATH, saved);
      },

      /** `ids` is the full sidebar order after the drop; only the moved board is rewritten when possible. */
      moveBoard(boards: Board[], movedId: string, ids: string[]) {
        const byId = new Map(boards.map((b) => [b.id, b]));
        for (const [id, order] of reorder(ids, movedId, (id) => byId.get(id)?.order)) {
          const b = byId.get(id);
          if (b) saveBoard({ ...b, order });
        }
      },

      /**
       * A new board from a Trello board or GitLab issues: its columns, labels and
       * cards (numbered in order), checklists, comments (signed with their author's
       * name in the text). Not an action to undo: the board can go to the trash.
       */
      importBoard(imported: ImportedBoard, existing: Board[]): Board {
        const at = now();
        const orders = existing.map((b) => b.order).filter((o): o is number => o !== undefined);
        const columns = imported.columns.map((name) => ({ id: uid(), name, ...(isDoneName(name) ? { collapsed: true } : {}) }));
        const labels = imported.labels.map((l) => ({ id: uid(), name: l.name, color: l.color }));
        const board: Board = {
          id: uid(),
          name: imported.name,
          columns,
          labels,
          ...(orders.length ? { order: Math.max(...orders) + 1 } : {}),
          createdAt: at,
          updatedAt: at,
        };
        if (boardProblem(board)) throw new Error(t("import.refused", { name: board.name }));
        setData((d) => ({ ...d, boards: sortBoards([...d.boards, board]), cards: { ...d.cards, [board.id]: [] } }));
        writeJson(boardPath(board.id), board);
        const inColumn = new Map<string, number>();
        const was = tracking.current;
        tracking.current = false;
        try {
          imported.cards.forEach((c, i) => {
            const columnId = columns.find((col) => col.name === c.column)?.id ?? columns[0].id;
            const order = inColumn.get(columnId) ?? 0;
            inColumn.set(columnId, order + 1);
            const card: Card = {
              id: uid(),
              number: i + 1,
              boardId: board.id,
              columnId,
              order,
              title: c.title,
              description: c.description,
              labels: c.labels.map((name) => labels.find((l) => l.name === name)?.id).filter((id): id is string => !!id),
              priority: null,
              due: c.due,
              checklist: c.checklist.map((item) => ({ id: uid(), text: item.text, done: item.done })),
              links: [],
              branch: null,
              mergeRequest: null,
              claimedBy: null,
              archivedAt: c.archived ? at : null,
              createdAt: at,
              updatedAt: at,
            };
            if (cardProblem(card)) return;
            saveCard(card);
            const comments: CardComment[] = c.comments.map((m) => ({
              id: uid(),
              cardId: card.id,
              createdAt: /^\d{4}-\d{2}-\d{2}T/.test(m.date) ? new Date(m.date).toISOString() : at,
              author: { host: hostRef.current },
              text: t("import.commentBy", { author: m.author, source: imported.source === "trello" ? "Trello" : "GitLab", text: m.text }),
            }));
            if (comments.length) {
              setData((d) => ({ ...d, comments: { ...d.comments, [card.id]: comments } }));
              for (const comment of comments) writeJson(commentPath(comment, board.id), comment);
            }
          });
        } finally {
          tracking.current = was;
        }
        return board;
      },

      /** A new board, set up from a template (simple, development, or a copy of a board's set-up). */
      createBoard(name: string, existing: Board[], template: BoardTemplate = DEFAULT_TEMPLATE): Board {
        const t = now();
        const orders = existing.map((b) => b.order).filter((o): o is number => o !== undefined);
        const board: Board = {
          id: uid(),
          name,
          ...fromSetup(boardSetup(template, existing)),
          ...(orders.length ? { order: Math.max(...orders) + 1 } : {}),
          createdAt: t,
          updatedAt: t,
        };
        setData((d) => ({ ...d, boards: [...d.boards, board], cards: { ...d.cards, [board.id]: [] } }));
        writeJson(boardPath(board.id), board);
        return board;
      },

      /** Hides the board; it stays on disk, restorable, until purged. */
      trashBoard(board: Board) {
        saveBoard({ ...board, archivedAt: now() });
      },

      restoreBoard(board: Board) {
        saveBoard({ ...board, archivedAt: null });
      },

      /** Deletes the board folder and all its cards for good. */
      purgeBoard(boardId: string) {
        setData((d) => {
          const cards = { ...d.cards };
          delete cards[boardId];
          return { ...d, boards: d.boards.filter((b) => b.id !== boardId), cards };
        });
        removePath(boardDir(boardId));
      },

/**
       * Attaches a file: the file itself is written right away (it can't wait in
       * the queue, being large), then its description. Fails with a message when
       * the file is too big or the folder refuses it.
       */
      async addAttachment(card: Card, file: File) {
        if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(t("attach.tooBig", { name: file.name }));
        const id = uid();
        const attachment: Attachment = {
          id,
          cardId: card.id,
          name: file.name || t("attach.pasted"),
          type: file.type || "application/octet-stream",
          size: file.size,
          file: storedName(id, file.name || "capture.png"),
          createdAt: now(),
          author: { host: hostRef.current },
        };
        await backend.writeAttachment(attachmentFilePath(attachment, card.boardId), await readAsBase64(file));
        setData((d) => ({ ...d, attachments: { ...d.attachments, [card.id]: [...(d.attachments[card.id] ?? []), attachment] } }));
        writeJson(attachmentMetaPath(attachment, card.boardId), attachment);
      },

      removeAttachment(attachment: Attachment, boardId: string) {
        setData((d) => ({
          ...d,
          attachments: { ...d.attachments, [attachment.cardId]: (d.attachments[attachment.cardId] ?? []).filter((a) => a.id !== attachment.id) },
        }));
        removePath(attachmentMetaPath(attachment, boardId));
        removePath(attachmentFilePath(attachment, boardId));
      },

/** A copy of the card at the bottom of its column, with the board's next number. */
      duplicateCard(card: Card): Card {
        const siblings = dataRef.current.cards[card.boardId] ?? [];
        const bottom = siblings.filter((c) => c.columnId === card.columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
        const floor = dataRef.current.boards.find((b) => b.id === card.boardId)?.archivedNumber;
        const copy = duplicateOf(card, t("transfer.copyTitle", { title: card.title }), bottom, nextNumber(siblings, floor));
        saveCard(copy);
        return copy;
      },

      /**
       * Moves a card to another board, in the given column, at its bottom. The card
       * keeps its id, so links to it still work; labels and priority follow by
       * name; its comments, history and attachments move with it. It gets the
       * new board's next number. Returns the moved card.
       */
      async moveCardToBoard(card: Card, target: Board, columnId: string): Promise<Card> {
        const d = dataRef.current;
        const source = d.boards.find((b) => b.id === card.boardId);
        if (!source || source.id === target.id) return card;
        const targetCards = (d.cards[target.id] ?? []).filter((c) => c.id !== card.id);
        const order = targetCards.filter((c) => c.columnId === columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
        const before = currentCard(card.id, source.id) ?? card;
        const moved: Card = {
          ...before,
          ...mapByName(before, source, target),
          boardId: target.id,
          columnId,
          order,
          number: nextNumber(targetCards, target.archivedNumber),
          updatedAt: nextUpdatedAt(before.updatedAt),
        };
        await relocate(before, source, moved);
        // Undoable: the card goes back to its board, with its number, comments, history and attachments (TOD-104).
        track({ kind: "boardMove", id: card.id, before, after: moved, boardName: target.name });
        return moved;
      },

      addComment(card: Card, text: string) {
        const comment: CardComment = { id: uid(), cardId: card.id, createdAt: now(), author: { host: hostRef.current }, text };
        setData((d) => ({ ...d, comments: { ...d.comments, [card.id]: [...(d.comments[card.id] ?? []), comment] } }));
        writeJson(commentPath(comment, card.boardId), comment);
      },

      /** Only a comment written by hand on this computer is the user's own to correct. */
      ownComment: (comment: CardComment) => comment.author.host === hostRef.current && !comment.author.agent,

      editComment(comment: CardComment, boardId: string, text: string) {
        const next: CardComment = { ...comment, text, editedAt: now() };
        if (commentProblem(next)) return;
        setData((d) => ({
          ...d,
          comments: { ...d.comments, [comment.cardId]: (d.comments[comment.cardId] ?? []).map((c) => (c.id === comment.id ? next : c)) },
        }));
        writeJson(commentPath(next, boardId), next);
      },

      deleteComment(comment: CardComment, boardId: string) {
        setData((d) => ({
          ...d,
          comments: { ...d.comments, [comment.cardId]: (d.comments[comment.cardId] ?? []).filter((c) => c.id !== comment.id) },
        }));
        removePath(commentPath(comment, boardId));
      },

      /** Links two cards, writing the link on both, each in its own direction. */
      linkCards(from: Card, type: LinkType, to: Card) {
        saveCard(withLink(from, type, to.id));
        saveCard(withLink(to, inverseOf(type), from.id));
      },

      /** Removes the link from `from`, and from the other card when it is still there. */
      /** This computer works on the card (by hand: no agent, no conversation). */
      claimCard(card: Card) {
        saveCard({ ...card, claimedBy: newClaim({ host: hostRef.current }) });
      },

      /** This computer's claim, for a card not written yet (TOD-105). */
      claimHere(): Claim {
        return newClaim({ host: hostRef.current });
      },

      releaseCard(card: Card) {
        saveCard({ ...card, claimedBy: null });
      },

      unlinkCards(from: Card, to: Card | undefined, toId: string) {
        saveCard(withoutLink(from, toId));
        if (to && to.links.some((l) => l.cardId === from.id)) saveCard(withoutLink(to, from.id));
      },

      archiveCard(card: Card) {
        saveCard({ ...card, archivedAt: now() });
      },

      restoreCard,

      /**
       * Archived cards leave the folder read (TOD-122): their files go to the
       * board's archive, and they are no longer part of what the app holds.
       */
      putAway(cards: Card[]) {
        if (!cards.length) return;
        const gone = new Set(cards.map((c) => c.id));
        for (const card of cards) {
          lastSaved.current.delete(card.id);
          queueMove(card.boardId, card.id, false);
        }
        const without = <T>(byCard: Record<string, T>) => Object.fromEntries(Object.entries(byCard).filter(([id]) => !gone.has(id)));
        const drop = (d: Data): Data => ({
          ...d,
          cards: Object.fromEntries(Object.entries(d.cards).map(([b, list]) => [b, list.filter((c) => !gone.has(c.id))])),
          comments: without(d.comments),
          history: without(d.history),
          attachments: without(d.attachments),
        });
        dataRef.current = drop(dataRef.current);
        setData(drop);
      },

      /** Brings a card back from the archive, with its comments and history, then puts it back on its board. */
      restoreColdCard(board: Board, card: Card, cold: ColdData, cards: Card[]) {
        queueMove(card.boardId, card.id, true);
        const add = (d: Data): Data => ({
          ...d,
          cards: { ...d.cards, [card.boardId]: [...(d.cards[card.boardId] ?? []).filter((c) => c.id !== card.id), card] },
          comments: { ...d.comments, [card.id]: cold.comments[card.id] ?? [] },
          history: { ...d.history, [card.id]: cold.history[card.id] ?? {} },
          attachments: { ...d.attachments, [card.id]: cold.attachments[card.id] ?? [] },
        });
        dataRef.current = add(dataRef.current);
        setData(add);
        restoreCard(board, card, cards);
      },

      /** Deletes for good a card of the archive, with all that went with it. */
      deleteColdCard(card: Card) {
        removePath(archiveDir(card.boardId, card.id));
      },

      /** The column's cards are archived, not deleted, so they can still be restored. */
      deleteColumn(board: Board, columnId: string, cards: Card[]) {
        const t = now();
        cards.filter((c) => c.columnId === columnId && !c.archivedAt).forEach((c) => saveCard({ ...c, archivedAt: t }));
        saveBoard({ ...board, columns: board.columns.filter((c) => c.id !== columnId) });
      },

      newCard(board: Board, columnId: string, title: string, order: number, number?: number): Card {
        const card = blankCard(board, columnId, title, order, number);
        saveCard(card);
        return card;
      },

      /** A card not written yet, for the editor to fill in before the first save. */
      draftCard: blankCard,
    };
  }, [writeJson, removePath, enqueue, backend]);

  // Ids of the cards and boards with a change the disk hasn't confirmed yet.
  const unsavedIds = useMemo(() => new Set(unsaved.map(idOfPath).filter((id): id is string => !!id)), [unsaved]);

  return { data, status, error, host, actions, reload, unsaved, unsavedIds, failures, nextRetry, retryNow, pending, slow, lastAction };
}

function blankCard(board: Board, columnId: string, title: string, order: number, number?: number): Card {
  const t = now();
  return {
    id: uid(),
    ...(number ? { number } : {}),
    boardId: board.id,
    columnId,
    order,
    title,
    description: "",
    labels: [],
    priority: null,
    due: null,
    checklist: [],
    links: [],
    branch: null,
    mergeRequest: null,
    claimedBy: null,
    archivedAt: null,
    createdAt: t,
    updatedAt: t,
  };
}

export type Actions = ReturnType<typeof useTodoom>["actions"];
