import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Board, BoardCategory, MachineName, Card, CustomTemplate } from "./types";

import { backend, isServed, isTauri } from "./lib/backend";
import { expiredBoards, useTodoom, type OnLoaded } from "./lib/store";
import { loadTrashSeen, noteTrashed, saveTrashSeen } from "./lib/trash";
import { indexCards } from "./lib/links";
import { archivedNumber, numbering, reservedKeys, settledKeys } from "./lib/shortid";
import { useUpdater } from "./lib/updater";
import { notifyChanges, notifyDriveStopped, ringReminders } from "./lib/notifier";
import { useCloseGuard } from "./lib/closeGuard";
import { useSettingsLayers, type SettingsLayers } from "./lib/settingsLayers";
import { getLang, systemLang, t } from "./lib/i18n";
import { useLanguage } from "./lib/useLanguage";
import { localGet, localSet, toISODate } from "./lib/utils";
import { Sidebar } from "./components/Sidebar";
import { SWEEP_MS, SWEEP_RETRY_MS, nextSweepBoard, sweepBusy } from "./lib/sweep";
import { BoardView } from "./components/BoardView";
import { CardWindow } from "./components/CardWindow";
import { Setup } from "./components/Setup";
import { defaultTemplate } from "./lib/templates";
import { useAppearance } from "./lib/theme";
import { veilOf } from "./lib/appearance";
import { addCategory, moveCategory, removeCategory, renameCategory } from "./lib/categories";
import { uid } from "./lib/ids";
import { UndoToast } from "./components/UndoToast";
import { RefusedToast } from "./components/RefusedToast";
import { ViewPage } from "./components/ViewPage";
import { rescheduled } from "./lib/calendar";
import { filterFor, forgetLocalViews, localViews, needsPage, viewsFrom, type SavedView } from "./lib/views";
import { NO_FILTER, saveFilter } from "./lib/sorting";
import { RoutineToast, type RoutineNotice } from "./components/RoutineToast";
import { CaptureForm } from "./components/QuickCapture";
import { Modal } from "./components/ui";
import { CAPTURE_BOARDS, CAPTURE_HELLO, CAPTURE_SEND, captureBoard, captureTitle, topOrder, type CaptureTarget } from "./lib/capture";
import { emitTo, listen } from "@tauri-apps/api/event";
import { dailySnapshot, snapshotHealth, takeSnapshot } from "./lib/snapshotter";
import type { SnapshotHealth } from "./lib/snapshots";
import { useReadingCopy, useWeeklyCopy } from "./lib/readingWriter";
import { useInbox } from "./lib/inboxWatcher";
import { notificationsOn } from "./lib/notify";
import { clearPopup, usePopup } from "./lib/popup";
import { usePluginWatch } from "./lib/pluginWatch";
import { usePrWatch, type MergeHandlers } from "./lib/prWatcher";
import { askedCard, cardAt } from "./lib/cardAddress";
import { staleClaims, staleLimits } from "./lib/activityFeed";
import { ciByUrl } from "./lib/handedBack";
import { aroundInQueue } from "./lib/reviewQueue";
import { awaitsVerdict, sentBack } from "./lib/verdict";
import { PrCi } from "./components/PrCi";
import { mayMoveOnMerge, stillToWrite } from "./lib/reviewWatch";
import { DEFAULT_KEEP } from "./lib/snapshots";
import { mayShowImage } from "./lib/imageSize";
import { agenda, dueCards } from "./lib/calendar";
import { nextOfRoutine, pendingRepeats } from "./lib/recurring";
import { workLeftByBoard } from "./lib/workLeft";
import { dueForArchive } from "./lib/autoArchive";
import { createSettler } from "./lib/settling";
import { dueForColdStorage } from "./lib/coldStorage";
import { parseCold } from "./lib/coldRead";
import { mergedHistory } from "./lib/activity";
import { MyWork, myWork, myWorkColumns } from "./components/MyWork";
import { GlobalSearch } from "./components/GlobalSearch";
import { CommandPalette, ShortcutsHelp, type Command } from "./components/CommandPalette";
import { JournalWindow } from "./components/JournalWindow";
import { clearJournal, journalSeenAt, takeBack, unseen } from "./lib/conflictJournal";
import { isTyping, modalOpen } from "./lib/keys";
import type { Waiting } from "./lib/folderSwitch";

/** One empty list, so a board is not drawn again for nothing. */
// Pages read when they are first shown (TOD-252).
const SettingsPage = lazy(() => import("./components/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const HealthSection = lazy(() => import("./components/HealthSection").then((m) => ({ default: m.HealthSection })));
const CiPage = lazy(() => import("./components/CiPage").then((m) => ({ default: m.CiPage })));
const MetricsPage = lazy(() => import("./components/MetricsPage").then((m) => ({ default: m.MetricsPage })));
const CategoryPage = lazy(() => import("./components/CategoryPage").then((m) => ({ default: m.CategoryPage })));
const CalendarPage = lazy(() => import("./components/CalendarPage").then((m) => ({ default: m.CalendarPage })));
const ActivityPage = lazy(() => import("./components/ActivityPage").then((m) => ({ default: m.ActivityPage })));

const NO_TEMPLATES: CustomTemplate[] = [];
const NO_MACHINES: MachineName[] = [];
const NO_QUEUE: string[] = [];
const NO_CATEGORIES: BoardCategory[] = [];

/** The board in that category (TOD-203), or in none for null. */
function inCategory(board: Board, category: string | null): Board {
  const { category: _was, ...rest } = board;
  return category ? { ...rest, category } : rest;
}

const PRESENCE_WINDOW_MS = 3 * 60_000;
/** How long the folder may stay unread before the backups' state is judged without today's snapshot (TOD-259). */
const BACKUP_PATIENCE_MS = 10 * 60_000;
/** A routine finished less than this long ago gets its « comes back on… » notice here. */
const ROUTINE_NOTICE_MS = 2 * 60_000;
/** Who signs, in a card's history, what Todoom did on its own (a merged PR/MR's card moved). */
const MERGE_AGENT = "Todoom";

export default function App() {
  const [dataDir, setDataDir] = useState<string | null | undefined>(undefined);
  const [settings, setSettings] = useState(false);
  const waiting = useRef<Waiting | null>(null);

  useEffect(() => {
    backend.getDataDir().then(setDataDir, () => setDataDir(null));
  }, []);

  if (dataDir === undefined) return <div className="splash">💀</div>;
  const setup = (!dataDir || settings) && (
    <Setup
      current={dataDir}
      waiting={waiting}
      onDone={(dir) => {
        setDataDir(dir);
        setSettings(false);
      }}
      onCancel={dataDir ? () => setSettings(false) : undefined}
    />
  );
  // The folder in use stays open behind: it holds the changes not written yet (TOD-180).
  return (
    <>
      {dataDir && (
        <div className="workspace" inert={settings}>
          <Workspace key={dataDir} dataDir={dataDir} waitingRef={waiting} onSettings={() => setSettings(true)} />
        </div>
      )}
      {setup}
    </>
  );
}

function Workspace({ dataDir, waitingRef, onSettings }: { dataDir: string; waitingRef: RefObject<Waiting | null>; onSettings: () => void }) {
  const settingsHere = useRef<SettingsLayers["settingsHere"] | null>(null);
  const notifyLoaded = useCallback<OnLoaded>((prev, next, prevComplete) => {
    settingsHere.current?.(next.settings).then((here) => notifyChanges(prev, next, prevComplete, here));
  }, []);
  const { data, status, error, host, actions, unsaved, unsavedIds, failures, nextRetry, retryNow, pending, slow, lastAction, refused, waiting, reload, conflictJournal, setConflictJournal, loadStats } = useTodoom(backend, notifyLoaded);
  // Automatic upkeep (numbers, keys, trash) waits for complete data: a card not downloaded yet
  // could take a number already used, a board not read yet could lose its key.
  const incomplete = status === "loading" || pending.length > 0;
  // The shared settings, under those changed on this computer (TOD-121).
  const layers = useSettingsLayers(backend, data.settings, actions.saveSettings);
  settingsHere.current = layers.settingsHere;
  const notifies = notificationsOn(layers.settings);
  useEffect(() => {
    if (!notifies) clearPopup();
  }, [notifies]);
  // An image still inside settings.json goes to its own file (TOD-254).
  const inlineImage = !!data.settings.background && !data.settings.backgroundFile;
  useEffect(() => {
    if (inlineImage && !data.settings.backgroundFile) actions.saveSettings(data.settings);
    // Once per image found there, not at each change of the settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inlineImage]);
  const appSettings = layers.settings;
  // Before the settings are read, keep the language last used here rather than flicker.
  const language = useLanguage(status === "loading" ? getLang() : (appSettings.language ?? systemLang()));
  useEffect(() => {
    backend.setLanguage(language).catch(() => {});
  }, [language]);
  const updater = useUpdater();
  useCloseGuard(unsaved.length, retryNow);
  useEffect(() => {
    waitingRef.current = waiting;
    return () => {
      waitingRef.current = null;
    };
  }, [waiting, waitingRef]);
  const [boardId, setBoardId] = useState(() => localGet("todoom-board"));
  // The page shown in place of a board, if any; the metrics page carries its scope ("all", a board id or "category:<id>").
  const [page, setPage] = useState<null | "settings" | "myWork" | "calendar" | "activity" | "ci" | { metrics: string } | { view: string } | { category: string }>(null);
  // Saved views (TOD-166), shared by every computer (TOD-329). `viewRound` redraws a board whose filter a view has just changed.
  const views = useMemo(() => viewsFrom(appSettings.savedViews), [appSettings.savedViews]);
  const [viewRound, setViewRound] = useState(0);
  const changeViews = (savedViews: SavedView[]) => layers.save({ ...appSettings, savedViews });
  // Those this computer kept for itself before: added to the shared ones once, then no longer read here.
  useEffect(() => {
    if (incomplete || error) return;
    const missing = localViews().filter((v) => !views.some((x) => x.id === v.id));
    if (missing.length) changeViews([...views, ...missing]);
    else forgetLocalViews();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the data is there, then once they are in it
  }, [incomplete, error, views]);
  const showSettings = page === "settings";
  const showMyWork = page === "myWork";
  const showCalendar = page === "calendar";
  const showActivity = page === "activity";
  const showCi = page === "ci";
  const metrics = page && typeof page === "object" && "metrics" in page ? page.metrics : null;
  const shownView = page && typeof page === "object" && "view" in page ? views.find((v) => v.id === page.view) : undefined;
  // Categories of boards (TOD-203): their list is in the shared settings, each board says its own.
  const categories = appSettings.boardCategories ?? NO_CATEGORIES;
  const shownCategory = page && typeof page === "object" && "category" in page ? categories.find((c) => c.id === page.category) : undefined;
  const saveCategories = (boardCategories: BoardCategory[]) => layers.save({ ...appSettings, boardCategories });
  const openMetrics = (scope: string) => setPage({ metrics: scope });
  const [showSearch, setShowSearch] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // The conflict journal (TOD-268), and when it was last opened: what came after is new.
  const [showJournal, setShowJournal] = useState(false);
  const [journalSeen, setJournalSeen] = useState(journalSeenAt);
  const [showCapture, setShowCapture] = useState(false);

  // App-wide keys: Ctrl + Shift + F searches every board, Ctrl + K opens the palette
  // (Cmd on a Mac); ? shows the shortcuts and / searches, unless the user is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".setup")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
        // Quick capture, inside the app (outside it, the same keys open the capture window).
        e.preventDefault();
        setShowCapture(true);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setShowSearch(true);
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((open) => !open);
      } else if (!mod && !e.altKey && !isTyping(e.target) && !modalOpen()) {
        if (e.key === "Escape" && !e.defaultPrevented) {
          // Back from a page shown in place of the board (TOD-175).
          setPage(null);
        } else if (e.key === "?") {
          e.preventDefault();
          setShowHelp(true);
        } else if (e.key === "/") {
          e.preventDefault();
          const field = document.querySelector<HTMLInputElement>(".board-tools .search");
          if (field) field.focus();
          else setShowSearch(true);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // A card to open once its board shows, after following a link from another board.
  const [linkedCard, setLinkedCard] = useState<string | null>(null);
  const activeBoards = useMemo(() => data.boards.filter((b) => !b.archivedAt), [data.boards]);
  const trashedBoards = useMemo(() => data.boards.filter((b) => b.archivedAt), [data.boards]);
  const board = activeBoards.find((b) => b.id === boardId) ?? activeBoards[0];

  // The upkeep below waits until what it writes has stayed the same for a few minutes: another
  // computer may have changed it, and Drive not have brought that yet (TOD-195). See settling.ts.
  const [settler] = useState(createSettler);
  const [settleTick, setSettleTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (settler.busy()) setSettleTick((n) => n + 1);
    }, 60_000);
    return () => window.clearInterval(id);
  }, [settler]);

  // Boards left in the trash longer than TRASH_DAYS, and seen there by this computer that
  // long, are deleted for good, once: after a snapshot, their folder kept on this computer
  // (Rust, remove_path), attachments included (TOD-218).
  const purged = useRef(new Set<string>());
  useEffect(() => {
    if (incomplete) return;
    const seen = noteTrashed(data.boards, loadTrashSeen());
    saveTrashSeen(seen);
    const due = settler.ready("purge", expiredBoards(data.boards, Date.now(), seen), (b) => b).filter((b) => !purged.current.has(b.id));
    if (!due.length) return;
    for (const b of due) purged.current.add(b.id);
    takeSnapshot("before-purge", appSettings.snapshotKeep ?? DEFAULT_KEEP)
      .then((name) => {
        // Not all downloaded yet: the snapshot would miss some files; tried again at the next read.
        if (!name) throw new Error("pending");
        for (const b of due) actions.purgeBoard(b.id);
      })
      .catch((e) => {
        console.warn("purge", e);
        for (const b of due) purged.current.delete(b.id);
      });
  }, [data.boards, incomplete, actions, settler, settleTick, appSettings.snapshotKeep]);
  // Columns with a delay archive the cards that stayed in them that long; see autoArchive.ts.
  // Checked on every read of the folder, and every hour for an app left open.
  const [hourTick, setHourTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setHourTick((n) => n + 1), 3_600_000);
    return () => window.clearInterval(id);
  }, []);
  // Reminders (TOD-166) ring on the clock, not on a change: looked at twice a minute.
  const latest = useRef(data);
  latest.current = data;
  useEffect(() => {
    const ring = () => void settingsHere.current?.(latest.current.settings).then((here) => ringReminders(latest.current, here));
    ring();
    const id = window.setInterval(ring, 30_000);
    return () => window.clearInterval(id);
  }, [status]);
  const driveStopped = useCallback(() => void settingsHere.current?.(latest.current.settings).then(notifyDriveStopped), []);
  useEffect(() => {
    if (incomplete) return;
    const due = activeBoards.flatMap((board) => dueForArchive(board, data.cards[board.id] ?? [], (id) => mergedHistory(data.history[id])));
    actions.untracked(() => {
      for (const card of settler.ready("archive", due, (c) => c)) actions.archiveCard(card);
    });
  }, [activeBoards, data.cards, data.history, incomplete, actions, hourTick, settler, settleTick]);
  // Cards archived over a month ago leave the folder read at every change (TOD-122).
  useEffect(() => {
    if (incomplete) return;
    const due = data.boards.flatMap((board) => dueForColdStorage(board, data.cards[board.id] ?? []));
    actions.putAway(settler.ready("putAway", due, (c) => c));
  }, [data.boards, data.cards, incomplete, actions, hourTick, settler, settleTick]);
  // The cards filed away, read for a search; checked against the boards as they are then.
  const dataRef = useRef(data);
  dataRef.current = data;
  const loadCold = useCallback(async () => {
    const files = await backend.readArchive();
    return parseCold(files, dataRef.current.boards, dataRef.current.cards);
  }, []);
  // Quick capture: an idea becomes a card at the top of the first column of the chosen board.
  const target = captureBoard(activeBoards, appSettings.captureBoard);
  const captureTarget: CaptureTarget = { boards: activeBoards.filter((b) => b.columns.length).map((b) => ({ id: b.id, name: b.name })), boardId: target?.id ?? null };
  const capture = (boardId: string, title: string) => {
    const b = activeBoards.find((x) => x.id === boardId);
    const column = b?.columns[0];
    if (!b || !column) return;
    const orders = (data.cards[b.id] ?? []).filter((c) => c.columnId === column.id && !c.archivedAt).map((c) => c.order);
    actions.newCard(b, column.id, title, topOrder(orders));
  };
  // The capture window asks for the boards, then sends the idea.
  const captureRef = useRef({ target: captureTarget, capture });
  captureRef.current = { target: captureTarget, capture };
  useEffect(() => {
    if (!isTauri || incomplete) return;
    const offs = [
      listen(CAPTURE_HELLO, () => emitTo("capture", CAPTURE_BOARDS, captureRef.current.target).catch(() => {})),
      listen<{ boardId: string; title: string }>(CAPTURE_SEND, (e) => {
        const title = captureTitle(e.payload.title);
        if (title) captureRef.current.capture(e.payload.boardId, title);
      }),
    ];
    return () => offs.forEach((off) => off.then((f) => f()));
  }, [incomplete]);
  // Plain text summaries for the phone, in the « lecture » folder.
  const workColumns = useMemo(() => myWorkColumns(appSettings), [appSettings]);
  useReadingCopy(appSettings.readingCopy !== false, !incomplete && !error, data.boards, data.cards, workColumns, hourTick, status === "saving");
  // Last week in review, once a week, beside them (TOD-71).
  useWeeklyCopy(appSettings.readingCopy !== false && appSettings.weeklySummary !== false, !incomplete && !error, activeBoards, data.cards, data.history, hourTick);
  // Ideas dropped from the phone into the inbox become cards.
  const inboxIssues = useInbox(appSettings.inbox !== false, !incomplete && !error, activeBoards, data.cards, unsavedIds, appSettings, actions);
  // PR/MR of the boards' repositories: what changed goes to the popup.
  // A card's PR/MR merged or closed (TOD-69): its state, and the move its board asks for,
  // written as « Todoom » in its history; a move can be undone (Ctrl + Z).
  const current = (boardId: string, cardId: string) => (data.cards[boardId] ?? []).find((c) => c.id === cardId);
  const mergeHandlers: MergeHandlers = {
    host: () => actions.claimHere().host,
    fresh: actions.fresh,
    apply: (outcomes) => {
      // Changed since they were decided (here or elsewhere): the next look sees them as they are now.
      for (const o of stillToWrite(outcomes, actions.cardNow)) {
        if (o.outcome === "moved") actions.saveCard(o.next, MERGE_AGENT);
        else actions.untracked(() => actions.saveCard(o.next, MERGE_AGENT));
      }
    },
    move: (boardId, cardId, columnId) => {
      const board = activeBoards.find((b) => b.id === boardId);
      const card = current(boardId, cardId);
      const column = board?.columns.find((c) => c.id === columnId) ?? null;
      if (!board || !card || !mayMoveOnMerge(card, board, column)) return;
      const order = (data.cards[boardId] ?? []).filter((c) => c.columnId === columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
      actions.saveCard({ ...card, columnId, order });
    },
  };
  const { openReviews, releases } = usePrWatch(!incomplete && !error, activeBoards, data.cards, appSettings, mergeHandlers);
  usePluginWatch(!incomplete && !error, activeBoards, appSettings);
  const prCi = useMemo(() => ciByUrl(openReviews), [openReviews]);
  // Today's snapshot of the data folder, once the folder is read in full; checked again every hour.
  const snapshotKeep = appSettings.snapshotKeep;
  // The backups' state is shown in the sidebar, not only in the console: a snapshot that
  // fails, that a restore would refuse, or none for 48 hours (TOD-220, TOD-259).
  const [backups, setBackups] = useState<SnapshotHealth | null>(null);
  const [backupTick, setBackupTick] = useState(0);
  const refreshBackups = useCallback(() => setBackupTick((n) => n + 1), []);
  useEffect(() => {
    let gone = false;
    const look = async () => {
      let failed: string | null = null;
      let waiting = incomplete || !!error;
      if (!waiting) {
        try {
          waiting = (await dailySnapshot(snapshotKeep ?? DEFAULT_KEEP)) === "waiting";
        } catch (e) {
          console.warn("snapshot", e);
          failed = (e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, "");
        }
      }
      const health = await snapshotHealth(failed);
      if (!gone) setBackups(waiting && health.stale && !health.problem ? { ...health, problem: t("snapshots.pending") } : health);
    };
    // The folder isn't read yet (it is opening, or Drive still downloads it): today's
    // snapshot will come. Said only if that lasts, not at every start.
    const timer = setTimeout(() => look().catch((e) => console.warn("snapshot", e)), incomplete || error ? BACKUP_PATIENCE_MS : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [incomplete, error, hourTick, backupTick, snapshotKeep]);
  const [routineNotice, setRoutineNotice] = useState<RoutineNotice | null>(null);
  // A routine finished (in a « done » column) brings its next card, at once when finished here; see recurring.ts.
  useEffect(() => {
    if (incomplete) return;
    const today = toISODate(new Date());
    for (const { card, board } of settler.ready("repeat", pendingRepeats(activeBoards, data.cards), (r) => r.card, (r) => actions.justSavedHere(r.card))) {
      const column = board.columns[0];
      if (!column) continue;
      const cards = data.cards[board.id] ?? [];
      const last = cards.filter((c) => c.columnId === column.id && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1);
      // Another computer may have made it already: then only the repetition is moved.
      const found = nextOfRoutine(card, board, today, last + 1, cards);
      // No valid next card: the finished one keeps its repetition rather than losing the routine (TOD-83).
      if (!found) {
        console.warn("routine : carte suivante impossible", card.id);
        continue;
      }
      const { next, made } = found;
      actions.untracked(() => {
        if (made) actions.saveCard(next);
        actions.saveCard({ ...card, repeat: null });
      });
      // Finished just now (not long ago, on another computer): say when it comes back.
      if (made && Date.now() - Date.parse(card.updatedAt) < ROUTINE_NOTICE_MS) setRoutineNotice({ next, column: column.name });
    }
  }, [activeBoards, data.cards, incomplete, actions, settler, settleTick]);
  // « Stop the routine »: its next card goes to the archive, as it is now.
  const stopRoutine = (next: Card) => {
    const latest = (data.cards[next.boardId] ?? []).find((c) => c.id === next.id) ?? next;
    if (!latest.archivedAt) actions.archiveCard(latest);
  };
  // Every board gets a key and every card a number (SOL-42). Same rules on every
  // computer, so two of them doing it at once write the same thing.
  useEffect(() => {
    if (incomplete) return;
    // A key of its own for each board (TOD-274): the oldest keeps a key two boards carry.
    const keys = settledKeys(data.boards);
    const boards: { board: Board; atOnce: boolean }[] = [];
    const cards: { card: Card; number: number }[] = [];
    for (const b of data.boards) {
      if (b.archivedAt) continue;
      const list = data.cards[b.id] ?? [];
      const key = keys.get(b.id) ?? b.key;
      // The highest number gone to the archive, kept on the board: never given again (TOD-124).
      const kept = b.archivedNumber ?? 0;
      const archived = archivedNumber(b, list);
      if (key !== b.key || archived > kept) {
        const atOnce = list.some((c) => c.archivedAt && (c.number ?? 0) > kept && actions.justSavedHere(c));
        boards.push({ board: { ...b, key, ...(archived > kept ? { archivedNumber: archived } : {}) }, atOnce });
      }
      cards.push(...numbering(list, b.archivedNumber));
    }
    actions.untracked(() => {
      for (const { board } of settler.ready("boards", boards, (x) => x.board, (x) => x.atOnce)) actions.saveBoard(board);
      for (const { card, number } of settler.ready("numbers", cards, (x) => x.card, (x) => actions.justSavedHere(x.card))) actions.saveCard({ ...card, number });
    });
  }, [data.boards, data.cards, incomplete, actions, settler, settleTick]);

  // Google Drive conflict copies of cards (TOD-151): merged once the folder is whole.
  useEffect(() => {
    if (!incomplete && data.conflicts.length) actions.settle(data.conflicts);
  }, [data.conflicts, incomplete, actions]);

  // A card opened over the page shown (TOD-322): closed, the page is still there, scrolled as it was.
  const [overPage, setOverPage] = useState<string | null>(null);
  const [toReview, setToReview] = useState<string[]>(NO_QUEUE);
  const openOver = (_boardId: string, cardId: string) => setOverPage(cardId);
  const openBoard = (id: string) => {
    setBoardId(id);
    setPage(null);
    setOverPage(null);
  };
  // The board list on a phone (TOD-264): closed once a board or a page is chosen.
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [boardId, page]);
  // Sweep mode (TOD-142): off at each launch, on only when the user asks. One board stays a minute; when the user is
  // in the middle of something (typing, a window open, a drag) or on a page, the sweep looks again a few seconds later.
  const [sweeping, setSweeping] = useState(false);
  const sweepNow = useRef({ ids: [] as string[], counts: {} as Record<string, number>, page: null as unknown });
  useEffect(() => {
    if (!sweeping) return;
    let timer = 0;
    const arm = (ms: number) => {
      timer = window.setTimeout(tick, ms);
    };
    const tick = () => {
      const now = sweepNow.current;
      if (now.page || sweepBusy()) return arm(SWEEP_RETRY_MS);
      const next = nextSweepBoard(now.ids, now.counts, board?.id);
      if (next) openBoard(next);
      else arm(SWEEP_MS);
    };
    arm(SWEEP_MS);
    return () => window.clearTimeout(timer);
    // The effect starts again on each board shown, by the sweep or by hand: a minute for each.
  }, [sweeping, board?.id]);
  const { backgroundDim } = appSettings;
  // Its file is shared: a picture declaring a huge size is left out rather than decoded (TOD-245).
  const background = useMemo(() => (appSettings.background && mayShowImage(appSettings.background) ? appSettings.background : null), [appSettings.background]);
  useAppearance(appSettings);
  const backgroundStyle = useMemo(() => (background ? { backgroundImage: `${veilOf(backgroundDim)}, url("${background}")` } : undefined), [background, backgroundDim]);

  useEffect(() => {
    if (board) localSet("todoom-board", board.id);
    // Only when the board changes, not on each edit of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board?.id]);

  const cardIndex = useMemo(() => indexCards(data.boards, data.cards), [data.boards, data.cards]);
  const openElsewhere = (id: string, cardId: string) => {
    openBoard(id);
    setLinkedCard(cardId);
  };
  // The address of a card (TOD-333), from a notification: opened once it is read, then forgotten.
  const [asked, setAsked] = useState(() => askedCard(location.hash));
  useEffect(() => {
    const onHash = () => setAsked(askedCard(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!asked) return;
    const found = cardAt(asked, cardIndex);
    if (!found && incomplete) return;
    if (found) openElsewhere(found.board.id, found.card.id);
    setAsked(null);
    history.replaceState(null, "", location.pathname + location.search);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openElsewhere is new at each render
  }, [asked, cardIndex, incomplete]);
  const over = overPage ? cardIndex.get(overPage) : undefined;
  // The cards to review it was opened from (TOD-324): from one to the next, those judged meanwhile left out.
  const around = over && aroundInQueue(toReview, over.card.id, (id) => {
    const l = cardIndex.get(id);
    return !!l && awaitsVerdict(l.card, l.board);
  });
  const saveTemplates = (cardTemplates: CustomTemplate[]) => layers.save({ ...appSettings, cardTemplates });
  // A click on a card's notice in the popup (TOD-212).
  usePopup(openElsewhere);
  // The board read it when it mounted; don't open it again on a later visit.
  useEffect(() => {
    if (linkedCard) setLinkedCard(null);
  }, [linkedCard]);

  const commands: Command[] = [
    ...(board && !page
      ? [{ id: "new", label: t("palette.newCard"), hint: "N", run: () => window.dispatchEvent(new Event("todoom:new-card")) }]
      : []),
    { id: "search", label: t("palette.searchAll"), hint: "Ctrl + Maj + F", run: () => setShowSearch(true) },
    { id: "capture", label: t("palette.capture"), hint: "Ctrl + Alt + N", run: () => setShowCapture(true) },
    { id: "mywork", label: t("palette.myWork"), run: () => setPage("myWork") },
    { id: "calendar", label: t("palette.calendar"), run: () => setPage("calendar") },
    { id: "activity", label: t("palette.activity"), run: () => setPage("activity") },
    ...(isServed ? [] : [{ id: "ci", label: t("palette.ci"), run: () => setPage("ci") }]),
    { id: "metrics", label: t("palette.metrics"), run: () => openMetrics(board && !page ? board.id : "all") },
    ...activeBoards.map((b) => ({ id: `board:${b.id}`, label: t("palette.goTo", { name: b.name }), hint: b.key, run: () => openBoard(b.id) })),
    ...categories.map((c) => ({ id: `category:${c.id}`, label: t("palette.goToCategory", { name: c.name }), run: () => setPage({ category: c.id }) })),
    { id: "sweep", label: t(sweeping ? "palette.sweepStop" : "palette.sweepStart"), run: () => setSweeping((on) => !on) },
    { id: "settings", label: t("palette.settings"), run: () => setPage("settings") },
    { id: "help", label: t("palette.help"), hint: "?", run: () => setShowHelp(true) },
  ];

  const myWorkCount = useMemo(
    () => myWork(activeBoards, data.cards, myWorkColumns(appSettings)).reduce((n, g) => n + g.columns.reduce((m, c) => m + c.cards.length, 0), 0),
    [activeBoards, data.cards, appSettings],
  );

  // Read on each render: the hourly tick redraws the app, so the counts below
  // follow the day's change for an app left open overnight (TOD-94).
  const today = toISODate(new Date());
  // Late or due today, every board: shown next to the calendar link.
  // Claims that look forgotten (TOD-332), looked at again as the hours pass.
  const limits = staleLimits(appSettings);
  const stale = useMemo(
    () => staleClaims(activeBoards, data.cards, data.history, data.comments, Date.now(), { hours: limits.hours, todoHours: limits.todoHours }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hourTick: the time that passed
    [activeBoards, data.cards, data.history, data.comments, limits.hours, limits.todoHours, hourTick],
  );
  const urgentCount = useMemo(() => {
    const now = agenda(dueCards(activeBoards, data.cards), today);
    return now.overdue.length + now.today.length;
  }, [activeBoards, data.cards, today]);

  // The work left on each board (TOD-174): a board where all is done is dimmed, and the sweep skips it.
  const counts = useMemo(() => workLeftByBoard(activeBoards, data.cards, today), [activeBoards, data.cards, today]);
  sweepNow.current = { ids: activeBoards.map((b) => b.id), counts, page };
  const others = data.presence.filter((p) => p.host !== host && Date.now() - Date.parse(p.at) < PRESENCE_WINDOW_MS);

  return (
    <PrCi.Provider value={prCi}>
    <div className={`app ${background ? "has-bg" : ""} ${navOpen ? "nav-open" : ""}`} style={backgroundStyle}>
      {/* On a phone (TOD-264) the board list slides in from the left. */}
      <button className="nav-toggle" onClick={() => setNavOpen((open) => !open)} aria-label={t("nav.toggle")} aria-expanded={navOpen}>
        ☰
      </button>
      {navOpen && <button className="nav-backdrop" onClick={() => setNavOpen(false)} aria-label={t("nav.toggle")} tabIndex={-1} />}
      <Sidebar
        boards={activeBoards}
        trashed={trashedBoards}
        cardsByBoard={data.cards}
        onRestore={(b) => actions.restoreBoard(b, data.boards)}
        onPurge={actions.purgeBoard}
        currentId={page ? undefined : board?.id}
        counts={counts}
        onSelect={openBoard}
        sweeping={sweeping}
        onToggleSweep={() => setSweeping((on) => !on)}
        onCreate={(name, template) => openBoard(actions.createBoard(name, data.boards, template).id)}
        defaultTemplate={defaultTemplate(appSettings.boardTemplate, activeBoards)}
        onImport={(imported) => {
          const { board: made, skipped } = actions.importBoard(imported, data.boards);
          openBoard(made.id);
          return skipped;
        }}
        settingsOpen={showSettings}
        onOpenSettings={() => setPage("settings")}
        myWorkOpen={showMyWork}
        metricsOpen={!!metrics}
        calendarOpen={showCalendar}
        calendarCount={urgentCount}
        onOpenCalendar={() => setPage("calendar")}
        ciOpen={showCi}
        onOpenCi={isServed ? undefined : () => setPage("ci")}
        activityOpen={showActivity}
        staleCount={stale.length}
        onOpenActivity={() => setPage("activity")}
        onOpenMetrics={() => openMetrics("all")}
        myWorkCount={myWorkCount}
        onOpenMyWork={() => setPage("myWork")}
        views={views}
        openViewId={shownView?.id}
        onDeleteView={(id) => changeViews(views.filter((v) => v.id !== id))}
        onOpenView={(view) => {
          const target = view.boardId ? activeBoards.find((b) => b.id === view.boardId) : undefined;
          if (!target || needsPage(view)) return setPage({ view: view.id });
          saveFilter(target.id, filterFor(target, view));
          setViewRound((n) => n + 1);
          openBoard(target.id);
        }}
        onOpenSearch={() => setShowSearch(true)}
        onShowKeys={() => setShowHelp(true)}
        journal={{ total: conflictJournal.length, unseen: unseen(conflictJournal, [], journalSeen) }}
        onOpenJournal={() => setShowJournal(true)}
        onMove={(movedId, ids, category) => actions.moveBoard(activeBoards, movedId, ids, category)}
        categories={categories}
        openCategoryId={shownCategory?.id}
        onOpenCategory={(id) => setPage({ category: id })}
        onMoveCategories={saveCategories}
        onCreateCategory={(name) => {
          const id = uid();
          saveCategories(addCategory(categories, name, id));
          setPage({ category: id });
        }}
        onSettings={onSettings}
        status={status}
        error={error}
        unsavedCount={unsaved.length}
        failures={failures}
        nextRetry={nextRetry}
        onRetry={retryNow}
        pendingCount={pending.length}
        slow={slow}
        dataDir={dataDir}
        others={others}
        presence={data.presence}
        host={host}
        onDriveStopped={driveStopped}
        issues={data.issues}
        backups={backups}
        version={updater.version}
        update={updater.state}
        onInstallUpdate={updater.install}
        missedUpdate={updater.missed}
        onForgetMissedUpdate={updater.forgetMissed}
      />
      <main className="main">
        {page && page !== "settings" && (
          <div className="page-back-bar">
            <button className="btn-ghost small" onClick={() => setPage(null)} title={t("page.backTitle")}>
              {board ? t("page.backTo", { board: board.name }) : t("settings.back")}
            </button>
          </div>
        )}
        <Suspense fallback={null}>
        {shownCategory ? (
          <CategoryPage
            category={shownCategory}
            boards={activeBoards}
            categories={categories}
            cards={data.cards}
            index={cardIndex}
            reviews={openReviews}
            releases={releases}
            onRename={(name) => saveCategories(renameCategory(categories, shownCategory.id, name))}
            onMove={(step) => saveCategories(moveCategory(categories, shownCategory.id, step))}
            onDelete={() => {
              // Its boards go back to those of no category, trashed ones too: nothing points to it any more.
              for (const b of data.boards) if (b.category === shownCategory.id) actions.saveBoard(inCategory(b, null));
              saveCategories(removeCategory(categories, shownCategory.id));
              setPage(null);
            }}
            onPlaceBoard={(boardId, category) => {
              const b = activeBoards.find((x) => x.id === boardId);
              if (b) actions.saveBoard(inCategory(b, category));
            }}
            onOpenBoard={openBoard}
            onOpenCard={openOver}
            onOpenMetrics={() => openMetrics(`category:${shownCategory.id}`)}
          />
        ) : shownView ? (
          <ViewPage
            view={shownView}
            boards={activeBoards}
            cards={data.cards}
            comments={data.comments}
            onOpenCard={openOver}
            onChange={(view) => changeViews(views.map((v) => (v.id === view.id ? view : v)))}
            onDelete={() => {
              changeViews(views.filter((v) => v.id !== shownView.id));
              setPage(null);
            }}
          />
        ) : showActivity ? (
          <ActivityPage boards={activeBoards} cards={data.cards} history={data.history} comments={data.comments} stale={stale} onRelease={actions.releaseCard} onSendBack={(b, card) => {
              const back = sentBack(card, b, data.cards[b.id] ?? []);
              if (back) actions.saveCard(back);
            }} onOpenCard={openOver} />
        ) : showCalendar ? (
          <CalendarPage
            boards={activeBoards}
            cards={data.cards}
            onOpenCard={openOver}
            onReschedule={(card, due) => actions.saveCard(rescheduled(card, due))}
          />
        ) : showCi ? (
          <CiPage boards={activeBoards} machineNames={appSettings.ciMachines ?? NO_MACHINES} onNameMachines={(ciMachines) => layers.save({ ...appSettings, ciMachines })} />
        ) : metrics ? (
          <MetricsPage
            boards={activeBoards}
            cards={data.cards}
            history={data.history}
            scope={metrics}
            categories={categories}
            onScope={openMetrics}
            onOpenCard={openOver}
          />
        ) : showMyWork ? (
          <MyWork
            boards={activeBoards}
            cards={data.cards}
            settings={appSettings}
            onSaveSettings={layers.save}
            index={cardIndex}
            comments={data.comments}
            reviews={openReviews}
            releases={releases}
            history={data.history}
            onOpen={(_board, cardId, queue) => {
              setToReview(queue ?? NO_QUEUE);
              setOverPage(cardId);
            }}
          />
        ) : showSettings ? (
          <SettingsPage
            settings={appSettings}
            onSave={layers.save}
            layers={layers}
            boards={activeBoards}
            onRestored={reload}
            onSnapshots={refreshBackups}
            health={<HealthSection backups={backups} data={data} onSave={actions.saveCard} onSaveBoard={actions.saveBoard} onOpenJournal={() => setShowJournal(true)} loadStats={loadStats} />}
            captureBoardId={target?.id ?? null}
            inboxIssues={inboxIssues}
            dataDir={dataDir}
            onChangeDataDir={onSettings}
            version={updater.version}
            update={updater.state}
            checkState={updater.checkState}
            onCheckUpdate={updater.checkNow}
            onInstallUpdate={updater.install}
            onBack={() => setPage(null)}
          />
        ) : board ? (
          <BoardView
            key={`${board.id} ${viewRound}`}
            onSaveView={(view) => changeViews([...views, view])}
            board={board}
            cards={data.cards[board.id] ?? []}
            actions={actions}
            unsavedIds={unsavedIds}
            index={cardIndex}
            otherKeys={reservedKeys(data.boards, board.id)}
            onOpenElsewhere={openElsewhere}
            onOpenMetrics={() => openMetrics(board.id)}
            initialOpenCardId={linkedCard}
            comments={data.comments}
            agents={data.agents[board.id]}
            attachments={data.attachments}
            allBoards={activeBoards}
            history={data.history}
            info={data.info[board.id]}
            templates={appSettings.cardTemplates ?? NO_TEMPLATES}
            onSaveTemplates={saveTemplates}
          />
        ) : status === "loading" || pending.length > 0 ? (
          <div className="empty-state">
            {t("common.loading")}
            {(slow || pending.length > 0) && <p className="muted load-hint">{t("load.slowHint")}</p>}
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-skull">💀</div>
            <h2>{t("empty.title")}</h2>
            <p>{t("empty.tagline")}</p>
            <button className="btn-primary big" onClick={() => setBoardId(actions.createBoard(t("empty.firstBoard"), data.boards, defaultTemplate(appSettings.boardTemplate, activeBoards)).id)}>
              {t("empty.create")}
            </button>
          </div>
        )}
        </Suspense>
      </main>
      {over && !over.board.archivedAt && (
        <CardWindow
          key={over.card.id}
          card={over.card}
          board={over.board}
          boardCards={data.cards[over.board.id] ?? []}
          boards={activeBoards}
          actions={actions}
          index={cardIndex}
          comments={data.comments}
          history={data.history}
          attachments={data.attachments}
          templates={appSettings.cardTemplates ?? NO_TEMPLATES}
          onSaveTemplates={saveTemplates}
          onClose={() => setOverPage(null)}
          onOpenCard={openOver}
          onFilterParts={() => {
            // On its board, like a saved view: the filter first, then the board drawn with it.
            saveFilter(over.board.id, { ...NO_FILTER, parent: over.card.id });
            setViewRound((n) => n + 1);
            openBoard(over.board.id);
          }}
          onSeeOnBoard={() => openElsewhere(over.board.id, over.card.id)}
          queue={
            around
              ? {
                  at: around.at,
                  total: toReview.length,
                  onNext: around.next ? () => setOverPage(around.next) : undefined,
                  onPrevious: around.previous ? () => setOverPage(around.previous) : undefined,
                }
              : undefined
          }
          onJudged={around ? () => setOverPage(around.next ?? around.previous) : undefined}
        />
      )}
      {showPalette && (
        <CommandPalette
          commands={commands}
          boards={data.boards}
          cards={data.cards}
          comments={data.comments}
          onOpenCard={openElsewhere}
          onClose={() => setShowPalette(false)}
        />
      )}
      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
      {showJournal && (
        <JournalWindow
          journal={conflictJournal}
          boards={data.boards}
          cards={data.cards}
          onTakeBack={(boardId, cardId, field) => {
            // The value set aside, put back on the card as it is now (TOD-268).
            const back = takeBack(data.cards[boardId]?.find((c) => c.id === cardId), field);
            if (back) actions.saveCard(back);
            return !!back;
          }}
          onClear={() => setConflictJournal(clearJournal())}
          onOpenCard={(boardId, cardId) => (setShowJournal(false), openElsewhere(boardId, cardId))}
          onClose={() => (setShowJournal(false), setJournalSeen(journalSeenAt()))}
        />
      )}
      <UndoToast lastAction={lastAction} onUndo={actions.undo} onRedo={actions.redo} />
      <RefusedToast refused={refused} />
      <RoutineToast notice={routineNotice} onStop={stopRoutine} />
      {showCapture && (
        <Modal onClose={() => setShowCapture(false)} className="capture-modal">
          <h3>{t("capture.title")}</h3>
          <CaptureForm
            target={captureTarget}
            onCancel={() => setShowCapture(false)}
            onSubmit={(boardId, title) => {
              capture(boardId, title);
              setShowCapture(false);
            }}
          />
        </Modal>
      )}
      {showSearch && (
        <GlobalSearch
          boards={data.boards}
          categories={categories}
          onSaveView={(view) => {
            changeViews([...views, view]);
            setPage({ view: view.id });
            setShowSearch(false);
          }}
          cards={data.cards}
          comments={data.comments}
          onOpen={openElsewhere}
          loadCold={loadCold}
          onRestoreCold={(b, card, cold) => {
            actions.restoreColdCard(b, card, cold, data.cards[b.id] ?? []);
            openElsewhere(b.id, card.id);
          }}
          onClose={() => setShowSearch(false)}
        />
      )}
    </div>
    </PrCi.Provider>
  );
}
