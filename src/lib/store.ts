import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Backend, FileEntry, Loaded } from "./backend";
import type { AppSettings, Attachment, Board, Card, CardComment, Claim, HistoryEvent, LinkType } from "../types";
import { nextUpdatedAt, now, reorder, uid } from "./utils";
import { boardInfoProblem, boardProblem, cardProblem, commentProblem, type IssueReason } from "./validate";
import { issueText } from "./doctor";
import { clipTitle, fitTitle } from "./newCard";
import type { Waiting } from "./folderSwitch";
import { capped, changesBetween, commentPath, commentsDir, eventsFor, historyDir, historyPath, writerName } from "./activity";
import { t } from "./i18n";
import { inverseOf, withLink, withoutLink } from "./links";
import { loadJournal, recordDecided, undoneIn, type JournalEntry } from "./conflictJournal";
import { addManual, removeEntry, stopTimer, timerStarted } from "./timeTracking";
import { recordSize, statsOf, type LoadStats } from "./loadStats";
import { presencePath } from "./version";

declare const __TODOOM_VERSION__: string | undefined;
const APP_VERSION = typeof __TODOOM_VERSION__ === "string" ? { version: __TODOOM_VERSION__ } : {};
import type { ImportedBoard } from "./importer";
import { ImportRefused, prepareImport, type PreparedImport } from "./importBoard";
import { newClaim } from "./claim";
import { boardSetup, DEFAULT_TEMPLATE, fromSetup, type BoardTemplate } from "./templates";
import { duplicateOf, movedTo } from "./transfer";
import { deriveKey, nextNumber, numberLeft, refOf, reservedKeys } from "./shortid";
import { trashName } from "./localTrash";
import type { TrashTag } from "./backend";
import { SETTLE_MS } from "./settling";
import { SETTINGS_PATH, WriteQueue, droppedWithMove, relocatePath, waits, type PendingOp, type WriteFailure } from "./writeQueue";
import { oneAtATime } from "./oneAtATime";
import { attachmentFilePath, attachmentMetaPath, attachmentsDir, MAX_ATTACHMENT_BYTES, storedName } from "./attachments";
import { forgetDeleted, rememberDeleted, takeDeleted } from "./deletedCards";
import { readAsBase64 } from "./fileData";
import { withBoard, withComment, withMoved, withoutComment } from "./dataEdits";
import { follow, returned, undoPlan, withEntry, type Deleted, type UndoEntry, type UndoGroup } from "./undo";
import { archiveDir, followsCard, type ColdData } from "./coldStorage";
import { DEFAULT_SETTINGS, forgetMissing, keepSame, kindOf, parse, sortBoards, type CardConflict, type Data, type FileIssue } from "./loadFolder";
import { writeSettings } from "./background";
import { emptyInfo, infoPath, writeSection, type BoardInfo, type InfoSection } from "./boardInfo";

export { DEFAULT_SETTINGS, parse };
export type { CardConflict, Data, FileIssue, PendingOp, WriteFailure };
export { droppedWithMove, waits };

/** How many actions can be undone, one after the other. */
const UNDO_DEPTH = 30;

export type SyncStatus = "loading" | "synced" | "saving" | "error";

const EMPTY: Data = { boards: [], cards: {}, presence: [], settings: DEFAULT_SETTINGS, issues: [], comments: {}, history: {}, agents: {}, attachments: {}, info: {}, conflicts: [] };

/** Whether settings.json may be written: not while it is left out (⚠) or not downloaded yet (TOD-217). */
export const settingsWritable = (issues: { path: string }[], pending: string[]) => fileWritable(SETTINGS_PATH, issues, pending);
/**
 * Forgets the cards saved here that a complete read of the folder no longer has where they
 * were saved: moved to another board or archived elsewhere, they mustn't be taken for the
 * card as it is now, and written back (TOD-224).
 */
export function forgetGone(saved: Map<string, Card>, data: Pick<Data, "cards">) {
  for (const [id, card] of saved) if (!(data.cards[card.boardId] ?? []).some((c) => c.id === id)) saved.delete(id);
}

/** A file the app couldn't read (⚠) or hasn't yet (downloading) is never written without a base (TOD-226). */
export const fileWritable = (path: string, issues: { path: string }[], pending: string[]) => !issues.some((i) => i.path === path) && !pending.includes(path);
// Safety net only: the folder watcher reports other machines' changes as they happen.
const POLL_MS = 120_000;
const HEARTBEAT_MS = 60_000;

const boardDir = (boardId: string) => `boards/${boardId}`;
const boardPath = (boardId: string) => `${boardDir(boardId)}/board.json`;
const cardPath = (c: Card) => `${boardDir(c.boardId)}/cards/${c.id}.json`;

/**
 * Files rewritten every minute whatever happens: the computers' presence and the
 * agents' status (is_heartbeat in paths.rs). They don't count in the load's revision.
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
  const { files, pending, tooBig, notUtf8, unchanged } = loaded;
  if (!unchanged) {
    const all = overlay(files, queue);
    forgetMissing(all);
    return keepSame(prev, parse(all, pending, tooBig, notUtf8));
  }
  const beats = parse(files.filter((f) => isHeartbeat(f.path)));
  return {
    ...prev,
    presence: beats.presence,
    agents: beats.agents,
    issues: [...prev.issues.filter((i) => !isHeartbeat(i.path)), ...beats.issues].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

/** A card on two boards newer than this may be a move still under way elsewhere: left alone. */
const HALF_MOVE_MS = 60_000;

/**
 * The moves to another board cut short (a card on two boards, see loadFolder), to finish:
 * the older copy's comments, history and attachments join the newer one, then it goes (TOD-223).
 */
export function halfMoves(issues: readonly FileIssue[], files: readonly FileEntry[], queue: ReadonlyMap<string, PendingOp>, nowMs = Date.now()): [string, PendingOp][] {
  const content = new Map(files.map((f) => [f.path, f.content]));
  const out: [string, PendingOp][] = [];
  for (const issue of issues) {
    const m = issue.path.match(/^boards\/([^/]+)\/cards\/([^/]+)\.json$/);
    if (issue.reason.code !== "two_boards" || !issue.reason.field || !m) continue;
    const [, from, cardId] = m;
    const to = issue.reason.field;
    const key = relocatePath(from, cardId, to);
    const left = content.get(issue.path);
    const there = content.get(`boards/${to}/cards/${cardId}.json`);
    if (queue.has(key) || left === undefined || there === undefined) continue;
    try {
      const stamp = (JSON.parse(left) as { updatedAt?: unknown }).updatedAt;
      const moved = JSON.parse(there) as { updatedAt?: unknown; title?: unknown };
      if (typeof moved.updatedAt !== "string" || !(nowMs - Date.parse(moved.updatedAt) >= HALF_MOVE_MS)) continue;
      const title = typeof moved.title === "string" ? moved.title : cardId;
      out.push([key, { kind: "relocate", from, to, cardId, content: there, expected: typeof stamp === "string" ? stamp : "", title, boardName: from }]);
    } catch {
      /* unreadable: left as it is, and said */
    }
  }
  return out;
}

/** The queue's key of a card's move: never a file's path, so it doesn't stand for the card's write. */
const movePath = (boardId: string, cardId: string, back: boolean) => `${archiveDir(boardId, cardId)}/${back ? "back" : "away"}`;

/** A queued change whose last attempt failed. */
const SLOW_LOAD_MS = 8_000;
/** While files are pending, the folder is loaded again after this, then twice as long each time, up to a minute (TOD-219). */
const PENDING_RETRY_MS = 3_000;
const PENDING_RETRY_MAX_MS = 60_000;
/** The wait before the next load, after `rounds` loads in a row that left files pending. */
export const pendingRetryDelay = (rounds: number) => Math.min(PENDING_RETRY_MAX_MS, PENDING_RETRY_MS * 2 ** Math.min(Math.max(rounds - 1, 0), 10));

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
    } else if (op.kind === "relocate") {
      // On its new board, with what follows it (TOD-223).
      for (const p of [...out.keys()]) {
        if (!followsCard(p, op.from, op.cardId)) continue;
        out.set(`boards/${op.to}/${p.slice(`boards/${op.from}/`.length)}`, out.get(p)!);
        out.delete(p);
      }
      out.delete(`boards/${op.from}/cards/${op.cardId}.json`);
      out.set(`boards/${op.to}/cards/${op.cardId}.json`, op.content);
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
  const pendingRef = useRef<string[]>([]);
  pendingRef.current = pending;
  // The folder has been slow to answer: said instead of an endless « loading ».
  const [slow, setSlow] = useState(false);
  const pendingTimer = useRef<number | undefined>(undefined);
  const pendingRounds = useRef(0);
  // Read by the actions, which don't change between renders.
  const hostRef = useRef("");
  hostRef.current = host;
  const dataRef = useRef(data);
  dataRef.current = data;
  // The last version of each card saved here, newer than `data` until it re-renders.
  const lastSaved = useRef(new Map<string, Card>());
  /** The moves cut short this app has finished, once each (TOD-223). */
  const finished = useRef(new Set<string>());
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const [failures, setFailures] = useState<WriteFailure[]>([]);
  const [nextRetry, setNextRetry] = useState<number | null>(null);
  // Undo (see undo.ts): the user's last actions; changes made in one go (a drag
  // rewriting several cards) are one action. Automatic changes aren't kept.
  const journal = useRef<UndoGroup[]>([]);
  const openGroup = useRef<UndoGroup | null>(null);
  // Redo (TOD-165): what each undo wrote, so that it can be undone in turn.
  const redoable = useRef<UndoGroup[]>([]);
  /** A change not written, because the app would refuse to read it back (TOD-181); told to the user. */
  const [refused, setRefused] = useState<{ reason: IssueReason } | null>(null);
  // The changes waiting for the disk (writeQueue.ts, TOD-240); one for the app's life, writing with the backend of the moment.
  const reloadRef = useRef<() => Promise<boolean>>(async () => false);
  const queueRef = useRef<WriteQueue | null>(null);
  // What was settled on its own when two writes crossed, on this computer (TOD-268).
  const [conflictJournal, setJournal] = useState<JournalEntry[]>(loadJournal);
  queueRef.current ??= new WriteQueue(backend, {
    status: setStatus,
    unsaved: setUnsaved,
    failed: (failed, retryAt) => {
      setFailures(failed);
      setNextRetry(retryAt);
    },
    refused: (reason) => setRefused({ reason }),
    reload: () => void reloadRef.current(),
    decided: (path, name, fields, ours, theirs) => setJournal(recordDecided(path, name, fields, ours, theirs)),
  });
  const writes = queueRef.current;
  writes.backend = backend;
  const capture = useRef<UndoGroup | null>(null);
  const tracking = useRef(true);
  const groupSeq = useRef(0);
  const [lastAction, setLastAction] = useState<UndoGroup | null>(null);

  // The revision of the data shown (see afterLoad): set only once that data is in place.
  const revision = useRef<string | undefined>(undefined);
  /** How long the last load took: to receive the files, then to read and draw them, in ms. */
  const took = useRef<[number, number] | undefined>(undefined);
  const [loadStats, setLoadStats] = useState<LoadStats | null>(null);
  /** Reads the folder again; false when it didn't (a write in progress, an error). */
  const readFolder = useCallback(async (): Promise<boolean> => {
    // A reload racing a write in progress could briefly resurrect the old state.
    if (writes.busy) {
      writes.askReload();
      return false;
    }
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    try {
      const asked = performance.now();
      const loaded = await backend.loadAll(revision.current, took.current);
      const received = performance.now();
      took.current = undefined;
      if (writes.busy) {
        writes.askReload();
        return false;
      }
      const { pending } = loaded;
      const prev = dataRef.current;
      const next = afterLoad(prev, loaded, writes.ops);
      const prevComplete = lastComplete.current;
      lastComplete.current = pending.length === 0;
      // A card saved here and no longer in the folder (moved, archived elsewhere) isn't « now » any more (TOD-224).
      if (!pending.length) {
        forgetGone(lastSaved.current, next);
        for (const [path, op] of halfMoves(next.issues, loaded.files, writes.ops)) {
          if (finished.current.has(path)) continue;
          finished.current.add(path);
          writes.enqueue(path, op);
        }
      }
      dataRef.current = next;
      revision.current = loaded.revision;
      setData(next);
      // Once drawn: the next load writes it in the log (TOD-247).
      if (!loaded.unchanged) {
        // The figures of this load for « Santé du dossier » (TOD-262), once drawn.
        const stats = statsOf(loaded.files, received - asked, loaded.stats);
        window.setTimeout(() => {
          took.current = [Math.round(received - asked), Math.round(performance.now() - received)];
          setLoadStats({ ...stats, drawnMs: took.current[1] });
          recordSize(stats);
        });
      }
      try {
        onLoadedRef.current?.(prev, next, prevComplete);
      } catch {
        /* a listener failing must not break loading */
      }
      setPending(pending);
      setError(null);
      setStatus(writes.ops.size ? "error" : "synced");
      // Loads again shortly while Drive downloads the rest.
      clearTimeout(pendingTimer.current);
      pendingRounds.current = pending.length ? pendingRounds.current + 1 : 0;
      if (pending.length) pendingTimer.current = window.setTimeout(() => reloadRef.current(), pendingRetryDelay(pendingRounds.current));
      return true;
    } catch (e) {
      setStatus("error");
      setError(String(e));
      return false;
    } finally {
      clearTimeout(slowTimer);
      setSlow(false);
    }
  }, [backend, writes]);
  // Asked by the folder's watcher, the window coming back, a timer, Drive: one read at a time, the last one asked wins.
  const reload = useMemo(() => oneAtATime(readFolder), [readFolder]);
  reloadRef.current = reload;

  const enqueue = useCallback((path: string, op: PendingOp) => writes.enqueue(path, op), [writes]);
  /** Retries now, skipping the wait; resolves once the attempt is over. */
  const retryNow = useCallback(() => writes.retryNow(), [writes]);

  // Files left by cards deleted before the app was last closed, once the folder is read in full.
  const swept = useRef(false);
  useEffect(() => {
    if (swept.current || status !== "synced" || pending.length) return;
    swept.current = true;
    for (const { boardId, cardId } of takeDeleted(data.cards))
      enqueue(attachmentsDir(boardId, cardId), { kind: "remove", trash: { group: trashName(), label: t("localTrash.label.attachments", { card: cardId }) } });
  }, [status, pending, data.cards, enqueue]);

  useEffect(() => {
    writes.open();
    return () => writes.dispose();
  }, [writes]);

  /** This folder's queue, for the screen that changes the folder. */
  const waiting = useMemo<Waiting>(
    () => ({
      count: () => writes.ops.size,
      retry: () => writes.retryNow(),
      hold: () => writes.hold(),
      release: () => writes.release(),
    }),
    [writes],
  );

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
      // With the app's version: the todoom command of this computer says when it is older (TOD-263).
      await backend.write(presencePath(name), JSON.stringify({ host: name, at: now(), ...APP_VERSION })).catch(() => {});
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
  /** `trash`: what the deletion is called in the local trash, where a copy goes first (TOD-260). */
  const removePath = useCallback((path: string, trash?: TrashTag) => enqueue(path, { kind: "remove", trash }), [enqueue]);
  /** A card's name in the local trash: its short id and title. */
  const cardLabel = useCallback((card: Card) => {
    const board = dataRef.current.boards.find((b) => b.id === card.boardId);
    return `${(board && refOf(board, card)) ?? card.id} « ${card.title} »`;
  }, []);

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
      // Added to the file as it is on disk: it may not be read yet (TOD-225).
      enqueue(historyPath(next.boardId, next.id, writer), { kind: "write", content: JSON.stringify({ cardId: next.id, writer, events: all }, null, 2), append: true });
    };

    /** The card as it is now: saved here last, or read from the folder. */
    const currentCard = (id: string, boardId: string): Card | undefined => {
      const fromData = (dataRef.current.cards[boardId] ?? []).find((c) => c.id === id);
      const fromHere = lastSaved.current.get(id);
      return fromHere && fromHere.boardId === boardId && (!fromData || fromHere.updatedAt >= fromData.updatedAt) ? fromHere : fromData;
    };

    /** The card as last saved here or read, else as given. */
    const latestOf = (card: Card): Card => currentCard(card.id, card.boardId) ?? card;

    /** The attachments of deleted cards stay on disk while the deletion can be undone. */
    const forget = (group: UndoGroup) => {
      for (const e of group.entries) {
        if (e.kind !== "card" || e.after || !e.before) continue;
        removePath(attachmentsDir(e.before.boardId, e.id), { group: trashName(), label: t("localTrash.label.attachments", { card: cardLabel(e.before) }) });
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

    /**
     * Whether a file must not be written: the app would leave it out at the next
     * read, and what it holds would vanish from the screen. The windows check what
     * is typed in them first; this is for everything else.
     */
    const refuse = (reason: IssueReason | null): boolean => {
      if (reason) setRefused({ reason });
      return !!reason;
    };

    /** Writes a card; `agent` signs its history when the app did it on its own (« Todoom »). */
    const saveCard = (card: Card, agent?: string) => {
      const prev = currentCard(card.id, card.boardId);
      const saved = { ...card, updatedAt: nextUpdatedAt(card.updatedAt) };
      if (refuse(cardProblem(saved))) return;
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
      const trash = { group: trashName(), label: cardLabel(card) };
      removePath(cardPath(card), trash);
      removePath(commentsDir(card.boardId, card.id), trash);
      removePath(historyDir(card.boardId, card.id), trash);
      // Attached files can't be written back from memory: kept until the deletion can't be undone.
      if (undoable) rememberDeleted(card.boardId, card.id);
      else removePath(attachmentsDir(card.boardId, card.id), trash);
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
     * `from`: a move to another board, and its undo (TOD-104). `edited`: changes
     * saved along with the move, for its history.
     */
    /**
     * Moves a card to another board (TOD-223). Its files move on disk, as they are when the
     * queue gets there (a comment an agent added meanwhile goes too), after the changes
     * queued before; the card of the old board must still be the one moved, else nothing
     * moves and the folder is read again.
     */
    const relocate = (card: Card, from: Board, moved: Card, edited: HistoryEvent[] = []) => {
      const d = dataRef.current;
      const target = d.boards.find((b) => b.id === moved.boardId);
      if (!target) throw new Error(`board ${moved.boardId} not found`);
      // Its number is never given again on the board it leaves (TOD-228). Not a step to undo.
      const left = d.boards.find((b) => b.id === from.id);
      const number = left ? numberLeft(left, card, d.cards[from.id] ?? []) : null;
      if (left && number !== null) {
        const kept: Board = { ...left, archivedNumber: number, updatedAt: nextUpdatedAt(left.updatedAt) };
        dataRef.current = withBoard(dataRef.current, kept);
        setData((s) => withBoard(s, kept));
        writeJson(boardPath(kept.id), kept, left);
      }
      // At once in dataRef too: several cards moved in a row each get their own number and place.
      dataRef.current = withMoved(dataRef.current, moved, from.id);
      setData((s) => withMoved(s, moved, from.id));
      lastSaved.current.set(moved.id, moved);
      enqueue(relocatePath(from.id, card.id, target.id), {
        kind: "relocate",
        from: from.id,
        to: target.id,
        cardId: card.id,
        content: JSON.stringify(moved, null, 2),
        expected: card.updatedAt,
        title: card.title,
        boardName: from.name,
      });
      const column = (b: Board, id: string) => b.columns.find((c) => c.id === id)?.name ?? "?";
      // Added to the history file once it is on the new board.
      appendHistory(moved, [
        ...edited,
        {
          at: now(),
          by: { host: hostRef.current },
          field: "board",
          from: `${from.name} / ${column(from, card.columnId)}`,
          to: `${target.name} / ${column(target, moved.columnId)}`,
        },
      ]);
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
      writes.ops.delete(movePath(boardId, cardId, !back));
      enqueue(movePath(boardId, cardId, back), { kind: "move", boardId, cardId, back });
    };

    /**
     * Writes one section of a board's project sheet (TOD-127), signed by this
     * computer and dated, as the todoom command does: the fields given replace
     * those there, null removes one.
     */
    const saveBoardInfo = (boardId: string, section: InfoSection, fields: Record<string, unknown>): boolean => {
      if (!hostRef.current) return false;
      // No sheet read for this board while info.json is there unread: writing would wipe it.
      if (!dataRef.current.info[boardId] && !fileWritable(infoPath(boardId), dataRef.current.issues, pendingRef.current)) {
        setRefused({ reason: { code: "info_unread" } });
        return false;
      }
      const before = dataRef.current.info[boardId] ?? emptyInfo(boardId);
      const next: BoardInfo = {
        ...writeSection(before, section, fields, { host: hostRef.current }, now()),
        updatedAt: nextUpdatedAt(before.updatedAt),
      };
      if (boardInfoProblem(next)) return false;
      // At once in dataRef too: two sections written in a row both stay.
      const add = (d: Data): Data => ({ ...d, info: { ...d.info, [boardId]: next } });
      dataRef.current = add(dataRef.current);
      setData(add);
      writeJson(infoPath(boardId), next, before.updatedAt ? before : undefined);
      return true;
    };

    const saveBoard = (board: Board) => {
      const before = dataRef.current.boards.find((b) => b.id === board.id);
      const saved = { ...board, updatedAt: nextUpdatedAt(board.updatedAt) };
      if (refuse(boardProblem(saved))) return;
      if (before) track({ kind: "board", id: saved.id, before, after: saved });
      setData((d) => ({ ...d, boards: sortBoards(d.boards.map((b) => (b.id === saved.id ? saved : b))) }));
      writeJson(boardPath(saved.id), saved, before);
    };

    const putComment = (comment: CardComment, boardId: string) => {
      setData((d) => withComment(d, comment));
      writeJson(commentPath(comment, boardId), comment);
    };
    const dropComment = (comment: CardComment, boardId: string) => {
      setData((d) => withoutComment(d, comment));
      const card = (dataRef.current.cards[boardId] ?? []).find((c) => c.id === comment.cardId);
      removePath(commentPath(comment, boardId), { group: trashName(), label: t("localTrash.label.comment", { card: card ? cardLabel(card) : comment.cardId }) });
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
        for (const { comment, boardId, added } of plan.said) (added ? dropComment : putComment)(comment, boardId);
        if (plan.said.length) written.said = plan.said.map((s) => ({ ...s, added: !s.added }));
        plan.remove.forEach(deleteCard);
        for (const card of plan.recreate) recreateCard(card, group.deleted[card.id]);
        for (const { now: card, to } of plan.moveBack) {
          const from = boardOf(card.boardId)!;
          const back = returned(to, { ...card, updatedAt: nextUpdatedAt(card.updatedAt) }, dataRef.current.cards[to.boardId] ?? [], boardOf(to.boardId)?.archivedNumber);
          track({ kind: "boardMove", id: card.id, before: card, after: back, boardName: boardOf(to.boardId)!.name });
          // Queued: a failure shows with the other writes that failed.
          relocate(card, from, back);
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
          if (writes.ops.has(c.main)) continue;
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
        setJournal(undoneIn(group, stale));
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
        setJournal(undoneIn(undone, stale));
        if (written.entries.length) journal.current.push(written);
        setLastAction(journal.current[journal.current.length - 1] ?? null);
        return { group: written.entries.length ? written : undone, stale };
      },

      /**
       * Writes the shared settings, merged with what the disk has meanwhile (TOD-217). Never
       * while settings.json is left out (⚠) or not yet downloaded: the app shows the defaults
       * then, and writing them would wipe the categories, templates… of every computer.
       */
      saveSettings(settings: AppSettings): boolean {
        if (!settingsWritable(dataRef.current.issues, pendingRef.current)) {
          setRefused({ reason: { code: "settings_unread" } });
          return false;
        }
        const before = dataRef.current.settings;
        const write = writeSettings(before, { ...settings, updatedAt: nextUpdatedAt(settings.updatedAt) });
        dataRef.current = { ...dataRef.current, settings: write.shown };
        setData((d) => ({ ...d, settings: write.shown }));
        // The image first: settings.json never names a file that isn't there on this computer.
        if (write.add) writeJson(write.add.path, write.add.content);
        writeJson(SETTINGS_PATH, write.file, write.before);
        if (write.drop) removePath(write.drop);
        return true;
      },

      /**
       * `ids` is the sidebar order after the drop, of the boards around the moved one; only the
       * moved board is rewritten when possible. With `category`, it also goes into that category
       * (TOD-203), `ids` being then that category's boards; null takes it out of any.
       */
      moveBoard(boards: Board[], movedId: string, ids: string[], category?: string | null) {
        const byId = new Map(boards.map((b) => [b.id, b]));
        const orders = new Map(reorder(ids, movedId, (id) => byId.get(id)?.order));
        const moved = byId.get(movedId);
        if (moved && category !== undefined && (moved.category ?? null) !== category) {
          const { category: _was, ...rest } = moved;
          const order = orders.get(movedId) ?? moved.order;
          saveBoard({ ...rest, ...(category ? { category } : {}), ...(order !== undefined ? { order } : {}) });
          orders.delete(movedId);
        }
        for (const [id, order] of orders) {
          const b = byId.get(id);
          if (b) saveBoard({ ...b, order });
        }
      },

      /**
       * A new board from a Trello board or GitLab issues: its columns, labels and
       * cards (numbered in order), checklists, comments (signed with their author's
       * name in the text). Not an action to undo: the board can go to the trash.
       */
      /** A new board from an imported file, and what was left out of it; nothing is written when it is refused. */
      importBoard(imported: ImportedBoard, existing: Board[]): PreparedImport {
        let made: PreparedImport;
        try {
          made = prepareImport(imported, existing, { host: hostRef.current }, now());
        } catch (e) {
          throw e instanceof ImportRefused ? new Error(t("import.refused", { name: imported.name })) : e;
        }
        const { board, cards, comments } = made;
        const byCard: Record<string, CardComment[]> = {};
        for (const comment of comments) (byCard[comment.cardId] ??= []).push(comment);
        setData((d) => ({ ...d, boards: sortBoards([...d.boards, board]), cards: { ...d.cards, [board.id]: cards }, comments: { ...d.comments, ...byCard } }));
        writeJson(boardPath(board.id), board);
        for (const card of cards) writeJson(cardPath(card), card);
        for (const comment of comments) writeJson(commentPath(comment, board.id), comment);
        return made;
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

      /** Back from the trash; with a new key if another board took its key meanwhile (TOD-274). */
      restoreBoard(board: Board, boards: Board[] = []) {
        const others = boards.filter((b) => b.id !== board.id);
        const taken = !!board.key && reservedKeys(others).includes(board.key.toUpperCase());
        const key = taken ? deriveKey(board.name, reservedKeys(others)) : board.key;
        saveBoard({ ...board, key, archivedAt: null });
      },

      /** Deletes the board folder and all its cards for good. */
      purgeBoard(boardId: string) {
        setData((d) => {
          const cards = { ...d.cards };
          delete cards[boardId];
          return { ...d, boards: d.boards.filter((b) => b.id !== boardId), cards };
        });
        const name = dataRef.current.boards.find((b) => b.id === boardId)?.name ?? boardId;
        removePath(boardDir(boardId), { group: trashName(), label: t("localTrash.label.board", { name }) });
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
        const card = (dataRef.current.cards[boardId] ?? []).find((c) => c.id === attachment.cardId);
        const trash = { group: trashName(), label: t("localTrash.label.attachment", { card: card ? cardLabel(card) : attachment.cardId, name: attachment.name }) };
        removePath(attachmentMetaPath(attachment, boardId), trash);
        removePath(attachmentFilePath(attachment, boardId), trash);
      },

/** A copy of the card at the bottom of its column, with the board's next number. */
      duplicateCard(card: Card): Card {
        const siblings = dataRef.current.cards[card.boardId] ?? [];
        const bottom = siblings.filter((c) => c.columnId === card.columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
        const floor = dataRef.current.boards.find((b) => b.id === card.boardId)?.archivedNumber;
        const copy = duplicateOf(card, clipTitle(t("transfer.copyTitle", { title: card.title })), bottom, nextNumber(siblings, floor));
        saveCard(copy);
        return copy;
      },

      /**
       * Moves a card to another board, in the given column, at its bottom. The card
       * keeps its id, so links to it still work; labels and priority follow by
       * name; its comments, history and attachments move with it. It gets the
       * new board's next number. `edits`: what its open window hasn't saved yet, kept
       * too. Returns the moved card.
       */
      async moveCardToBoard(card: Card, edits: Partial<Card>, target: Board, columnId: string): Promise<Card> {
        const d = dataRef.current;
        const source = d.boards.find((b) => b.id === card.boardId);
        if (!source || source.id === target.id) return card;
        const latest = currentCard(card.id, source.id) ?? card;
        const to = movedTo(latest, edits, source, target, columnId, d.cards[target.id] ?? []);
        const before = to.before;
        const moved: Card = { ...to.moved, updatedAt: nextUpdatedAt(before.updatedAt) };
        const why = cardProblem(moved);
        if (why) throw new Error(issueText(why));
        const edited = eventsFor(changesBetween(latest, before, source), { host: hostRef.current });
        relocate(before, source, moved, edited);
        // Undoable: the card goes back to its board, with its number, comments, history and attachments (TOD-104).
        track({ kind: "boardMove", id: card.id, before, after: moved, boardName: target.name });
        return moved;
      },

      /** `withAction`: undone with the change of the card made just before, in the same action (TOD-325). */
      addComment(card: Card, text: string, withAction = false) {
        const comment: CardComment = { id: uid(), cardId: card.id, createdAt: now(), author: { host: hostRef.current }, text };
        if (refuse(commentProblem(comment))) return;
        putComment(comment, card.boardId);
        const group = openGroup.current;
        if (withAction && group) group.said = [...(group.said ?? []), { comment, boardId: card.boardId, added: true }];
      },

      /** Only a comment written by hand on this computer is the user's own to correct. */
      ownComment: (comment: CardComment) => comment.author.host === hostRef.current && !comment.author.agent,

      editComment(comment: CardComment, boardId: string, text: string) {
        const next: CardComment = { ...comment, text, editedAt: now() };
        if (refuse(commentProblem(next))) return;
        setData((d) => ({
          ...d,
          comments: { ...d.comments, [comment.cardId]: (d.comments[comment.cardId] ?? []).map((c) => (c.id === comment.id ? next : c)) },
        }));
        writeJson(commentPath(next, boardId), next);
      },

      deleteComment: dropComment,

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

      /** Changed on this computer in the last minutes: its copy isn't an old one Drive has yet to refresh (TOD-195). */
      justSavedHere(card: Card) {
        return lastSaved.current.get(card.id)?.updatedAt === card.updatedAt && Date.now() - Date.parse(card.updatedAt) < SETTLE_MS;
      },

      /** This computer's claim, for a card not written yet (TOD-105). */
      claimHere(): Claim {
        return newClaim({ host: hostRef.current });
      },

      releaseCard(card: Card) {
        saveCard({ ...card, claimedBy: null });
      },

      /** Starts this computer's timer on the card, and stops the one running on another card: one at a time (TOD-267). */
      startTimer(card: Card) {
        const all = Object.values(dataRef.current.cards).flat().map(latestOf);
        timerStarted(all, latestOf(card), { host: hostRef.current }).forEach((c) => saveCard(c));
      },

      stopTimer(card: Card) {
        const latest = latestOf(card);
        [stopTimer(latest, { host: hostRef.current })].filter((c) => c !== latest).forEach((c) => saveCard(c));
      },

      /** Minutes worked written by hand; false when refused (not 1 to 1440). */
      addTime(card: Card, minutes: number): boolean {
        const added = [addManual(latestOf(card), { host: hostRef.current }, minutes)].filter((c): c is Card => !!c);
        added.forEach((c) => saveCard(c));
        return added.length > 0;
      },

      removeTime(card: Card, entryId: string) {
        saveCard(removeEntry(latestOf(card), entryId));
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
        removePath(archiveDir(card.boardId, card.id), { group: trashName(), label: cardLabel(card) });
      },

      /** The column's cards are archived, not deleted, so they can still be restored. */
      deleteColumn(board: Board, columnId: string, cards: Card[]) {
        const t = now();
        cards.filter((c) => c.columnId === columnId && !c.archivedAt).forEach((c) => saveCard({ ...c, archivedAt: t }));
        saveBoard({ ...board, columns: board.columns.filter((c) => c.id !== columnId) });
      },

      newCard(board: Board, columnId: string, text: string, order: number, number?: number): Card {
        const card = { ...blankCard(board, columnId, "", order, number), ...fitTitle(text) };
        saveCard(card);
        return card;
      },

      /** A card not written yet, for the editor to fill in before the first save. */
      draftCard: blankCard,
    };
  }, [writeJson, removePath, cardLabel, enqueue, backend, writes.ops]);

  // Ids of the cards and boards with a change the disk hasn't confirmed yet.
  const unsavedIds = useMemo(() => new Set(unsaved.map(idOfPath).filter((id): id is string => !!id)), [unsaved]);

  return { data, status, error, host, actions, reload, unsaved, unsavedIds, failures, nextRetry, retryNow, pending, slow, lastAction, refused, waiting, conflictJournal, setConflictJournal: setJournal, loadStats };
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
