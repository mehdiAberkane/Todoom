import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { LIMITS } from "../lib/validate";
import {
  closestCenter,
  closestCorners,
  DndContext,
  DragOverlay,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove, horizontalListSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import type { Board, Card } from "../types";
import type { Actions } from "../lib/store";
import { dueStatus, formatDue, localGet, localSet, reorder, toISODate, uid } from "../lib/utils";
import { isAsleep } from "../lib/recurring";
import { cardColor, prioritiesOf } from "../lib/priority";
import { checklistDone, columnRole, inGroup, openBlockers, partProgress, takeColumn, type Located } from "../lib/links";
import { mergedHistory } from "../lib/activity";
import { clipTitle, linkedBack, placed, type NewCardExtras } from "../lib/newCard";
import { finishedPerWeek } from "../lib/timeline";
import type { CardComment, HistoryEvent } from "../types";
import { cleanKey, nextNumber, refOf, withKey } from "../lib/shortid";
import { viewOf, type SavedView } from "../lib/views";
import { SaveView } from "./SaveView";
import { useDragAccessibility, useDragSensors } from "../lib/dnd";
import { t, tn } from "../lib/i18n";
import { TRASH_DAYS } from "../lib/store";
import { ColumnPreview, ColumnView, type ColumnActions } from "./ColumnView";
import { CardBody, colorOf } from "./CardTile";
import { ExportMenu } from "./ExportMenu";
import { CardModal } from "./CardModal";
import { CardWindow } from "./CardWindow";
import { LabelManager } from "./LabelManager";
import { ArchiveModal } from "./ArchiveModal";
import { backend } from "../lib/backend";
import { parseCold } from "../lib/coldRead";
import { BoardContext, contextSummary } from "./BoardContext";
import { BulkBar, type BulkActions } from "./BulkBar";
import { LanesView } from "./LanesView";
import { laneRows, loadLaneMode, saveLaneMode, type LaneMode } from "../lib/lanes";
import type { Attachment, Column, CustomTemplate } from "../types";
import { extended, focusCard, focusedCardId, isTyping, modalOpen, nextCard, nextInLanes } from "../lib/keys";
import { blockOrders, dropTogether, movedOnTop, movedTogether, sameColumn, toggled, withHidden, withRange } from "../lib/selection";
import { byOrder, columnSort, DUE_FILTERS, loadFilter, matchesDue, matchesQuery, dropPlan, orderColumn, saveFilter, tiedWith, type BoardFilter, type ColumnSort, type DueFilter } from "../lib/sorting";
import { filterNames, hiddenByColumn, isFiltering } from "../lib/filterSummary";
import { FilterBanner } from "./FilterBanner";
import { AgentStatusChips } from "./AgentStatus";
import type { AgentStatus } from "../types";
import { DangerButton, InlineEdit } from "./ui";
import { ReviewsPanel } from "./ReviewsPanel";
import { useStable, useStableActions } from "../lib/useStable";
import { sameItems } from "../lib/same";
import { projectLife } from "../lib/sheetFields";
import type { BoardInfo } from "../lib/boardInfo";

type Lists = Record<string, string[]>;

// Read when they are first shown (TOD-252).
const DependencyGraph = lazy(() => import("./DependencyGraph").then((m) => ({ default: m.DependencyGraph })));
const ProjectSheet = lazy(() => import("./ProjectSheet").then((m) => ({ default: m.ProjectSheet })));

const COL = "col:";
const CARD = "card:";

export function BoardView({
  board,
  cards: allCards,
  actions,
  unsavedIds,
  index,
  onOpenElsewhere,
  onOpenMetrics,
  initialOpenCardId = null,
  onSaveView,
  otherKeys,
  comments,
  history,
  agents = [],
  attachments,
  allBoards,
  info,
  templates,
  onSaveTemplates,
}: {
  board: Board;
  cards: Card[];
  actions: Actions;
  unsavedIds: ReadonlySet<string>;
  /** Every card by id, on every board, for links. */
  index: Map<string, Located>;
  /** Opens a card of another board. */
  onOpenElsewhere: (boardId: string, cardId: string) => void;
  /** Opens the metrics page on this board. */
  onOpenMetrics: () => void;
  /** Card to open when the board shows, after following a link from another board. */
  initialOpenCardId?: string | null;
  onSaveView: (view: SavedView) => void;
  /** Keys of the other boards, which this one can't take. */
  otherKeys: string[];
  /** Comments by card id. */
  comments: Record<string, CardComment[]>;
  /** History by card id, then by writer. */
  history: Record<string, Record<string, HistoryEvent[]>>;
  /** Agents watching this board. */
  agents?: AgentStatus[];
  /** Attached files by card id. */
  attachments: Record<string, Attachment[]>;
  /** Every board, to move a card to another one. */
  allBoards: Board[];
  /** The board's project sheet (TOD-129), if it has one. */
  info?: BoardInfo;
  /** The user's card templates (TOD-192). */
  templates: CustomTemplate[];
  onSaveTemplates: (templates: CustomTemplate[]) => void;
}) {
  // Everything below works on the cards still on the board; archived ones only show in the archive.
  // The next cards of routines wait off the board until a few days before they are due (TOD-82).
  const today = toISODate(new Date());
  const cards = useMemo(() => allCards.filter((c) => !c.archivedAt && !isAsleep(c, today)), [allCards, today]);
  const waiting = useMemo(
    () => allCards.filter((c) => !c.archivedAt && isAsleep(c, today)).sort((a, b) => (a.wakeOn ?? "").localeCompare(b.wakeOn ?? "")),
    [allCards, today],
  );
  const archived = useMemo(() => allCards.filter((c) => c.archivedAt), [allCards]);
  // The cards filed away (TOD-122), read when the « Archives » window opens; checked against the board as it was then.
  const liveRef = useRef({ board, cards: allCards });
  liveRef.current = { board, cards: allCards };
  const boardId = board.id;
  const loadCold = useMemo(
    () => async () => {
      const files = await backend.readArchive(boardId);
      const { board: b, cards } = liveRef.current;
      return parseCold(files, [b], { [b.id]: cards });
    },
    [boardId],
  );
  // Cards finished per week, from the history: the last one is this week.
  const weekly = useMemo(() => finishedPerWeek(board, allCards, (id) => mergedHistory(history[id])), [board, allCards, history]);
  const [showArchive, setShowArchive] = useState(false);
  const [showGraph, setShowGraph] = useState(false);
  const [showContext, setShowContext] = useState(false);
  // The project sheet (TOD-129), in place of the columns.
  const [showSheet, setShowSheet] = useState(false);
  // The pull/merge request panel: open or not is remembered on this computer.
  // Served in a browser (todoom serve), there is no gh or glab behind: no PR/MR panel.
  const hasReviews = backend.kind !== "http";
  const [showReviews, setShowReviews] = useState(() => localGet("todoom-reviews-open") === "1");
  const toggleReviews = () =>
    setShowReviews((open) => {
      localSet("todoom-reviews-open", open ? "0" : "1");
      return !open;
    });
  // The filter bar comes back as it was left on this board (kept on this computer).
  const [saved] = useState(() => loadFilter(board.id));
  const [query, setQuery] = useState(saved.query);
  const [labelFilter, setLabelFilter] = useState<string[]>(saved.labels);
  const [priorityFilter, setPriorityFilter] = useState<string[]>(saved.priorities);
  const [dueFilter, setDueFilter] = useState<DueFilter>(saved.due);
  // A parent card and those grouped under it (TOD-266).
  const [parentFilter, setParentFilter] = useState<string | null>(saved.parent ?? null);
  // Swimlanes, kept per board on this computer.
  const [laneMode, setLaneMode] = useState<LaneMode>(() => loadLaneMode(board.id));
  const changeLaneMode = (mode: LaneMode) => {
    setLaneMode(mode);
    saveLaneMode(board.id, mode);
  };
  useEffect(() => {
    saveFilter(board.id, { query, labels: labelFilter, priorities: priorityFilter, due: dueFilter, ...(parentFilter ? { parent: parentFilter } : {}) });
  }, [board.id, query, labelFilter, priorityFilter, dueFilter, parentFilter]);
  const priorities = useMemo(() => prioritiesOf(board), [board]);
  const [openCardId, setOpenCardId] = useState<string | null>(initialOpenCardId);
  // A card asked for while this board is already shown (search, palette, link): open it too.
  useEffect(() => {
    if (initialOpenCardId) setOpenCardId(initialOpenCardId);
  }, [initialOpenCardId]);
  // Cards selected with Ctrl / Shift + click, and the last one clicked, where a Shift range starts.
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  // On a touch screen, no Ctrl nor Shift: a mode where a press selects (TOD-331).
  const [picking, setPicking] = useState(false);
  const [newCard, setNewCard] = useState<Card | null>(null);
  // The board picked for the new card in its editor (TOD-105); this one until then.
  const [newCardBoardId, setNewCardBoardId] = useState<string | null>(null);
  const newCardBoard = allBoards.find((b) => b.id === newCardBoardId) ?? board;
  // A file of a new card that couldn't be attached: said when that card opens.
  const [notice, setNotice] = useState<string | null>(null);
  const [showLabels, setShowLabels] = useState(false);
  const [newColumn, setNewColumn] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dragLists, setDragLists] = useState<Lists | null>(null);
  // Why a card did not stay where it was dropped (TOD-172), for a few seconds.
  const [heldBelow, setHeldBelow] = useState<string | null>(null);
  useEffect(() => {
    if (!heldBelow) return;
    const timer = window.setTimeout(() => setHeldBelow(null), 6000);
    return () => window.clearTimeout(timer);
  }, [heldBelow]);

  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  // How many cards each column holds, filters aside.
  const totals = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(c.columnId, (counts.get(c.columnId) ?? 0) + 1);
    return counts;
  }, [cards]);
  const colorFor = useCallback((card: Card) => cardColor(board, card), [board]);

  const doneItems = useMemo(() => new Map(cards.map((c) => [c.id, checklistDone(c, index)])), [cards, index]);
  // Only the cards that group others (TOD-266).
  const parts = useMemo(
    () =>
      new Map(
        cards.flatMap((c) => {
          const progress = partProgress(c, index);
          return progress ? [[c.id, progress] as const] : [];
        }),
      ),
    [cards, index],
  );

  // Only the blocked cards: an empty list made anew each time would redraw their tiles.
  const blockers = useMemo(
    () =>
      new Map(
        cards.flatMap((c) => {
          const open = openBlockers(c, index).map((b) => b.card.title);
          return open.length ? [[c.id, open] as const] : [];
        }),
      ),
    [cards, index],
  );

  const openLinked = (boardId: string, cardId: string) => {
    if (boardId === board.id) setOpenCardId(cardId);
    else onOpenElsewhere(boardId, cardId);
  };

  // The box shows what is typed at once; the columns follow when the browser has time.
  const sought = useDeferredValue(query);

  // `hidden`: how many cards the filters leave out of each column (TOD-301).
  const { computed, hidden } = useMemo(() => {
    const visible = (c: Card) =>
      matchesQuery(board, c, sought) &&
      labelFilter.every((l) => c.labels.includes(l)) &&
      (!priorityFilter.length || (!!c.priority && priorityFilter.includes(c.priority))) &&
      matchesDue(c, dueFilter) &&
      (!parentFilter || inGroup(c, parentFilter));
    const lists: Lists = Object.fromEntries(board.columns.map((c) => [c.id, []]));
    const fallback = board.columns[0]?.id;
    for (const c of [...cards].sort(byOrder)) {
      // Cards whose column was deleted on another machine land in the first column.
      const col = lists[c.columnId] ? c.columnId : fallback;
      if (col) lists[col].push(c.id);
    }
    // Each column in its own order: kept sorted (priority…), or by hand. The whole column
    // is ordered before the filters: a hidden card still holds those that wait on it.
    const byId = new Map(cards.map((c) => [c.id, c]));
    const shown: Lists = {};
    for (const column of board.columns) {
      shown[column.id] = orderColumn(lists[column.id].map((id) => byId.get(id)!), column, board)
        .filter(visible)
        .map((c) => c.id);
    }
    return { computed: shown, hidden: hiddenByColumn(lists, shown) };
  }, [cards, board, sought, labelFilter, priorityFilter, dueFilter, parentFilter]);

  const lists = dragLists ?? computed;
  // A column keeps the same list while its cards stay the same: a new one would make
  // dnd-kit redraw each of its tiles.
  const lastColumnCards = useRef(new Map<string, Card[]>());
  const columnCards = useMemo(() => {
    const next = new Map(
      board.columns.map((col) => {
        const list = (lists[col.id] ?? []).map((id) => cardById.get(id)!).filter(Boolean);
        return [col.id, sameItems(lastColumnCards.current.get(col.id), list)];
      }),
    );
    lastColumnCards.current = next;
    return next;
  }, [board, lists, cardById]);
  const columnIds = useMemo(() => board.columns.map((c) => COL + c.id), [board]);
  const listsRef = useRef(lists);
  listsRef.current = lists;

  const columnOf = (dndId: string): string | undefined => {
    if (dndId.startsWith(COL)) return dndId.slice(COL.length);
    const cardId = dndId.slice(CARD.length);
    return Object.keys(listsRef.current).find((col) => listsRef.current[col].includes(cardId));
  };

  const sensors = useDragSensors();

  // Columns only collide with columns; cards prefer the card under the pointer, then the closest card of the hovered column.
  const collision: CollisionDetection = (args) => {
    const active = String(args.active.id);
    if (active.startsWith(COL)) {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter((c) => String(c.id).startsWith(COL)),
      });
    }
    // Keyboard drag: no pointer, the arrow keys move the card's rectangle instead.
    if (!args.pointerCoordinates) return closestCorners(args);
    const hits = pointerWithin(args);
    const cardHits = hits.filter((h) => String(h.id).startsWith(CARD));
    if (cardHits.length) return cardHits;
    const colHit = hits.find((h) => String(h.id).startsWith(COL));
    if (!colHit) return [];
    const ids = new Set((listsRef.current[String(colHit.id).slice(COL.length)] ?? []).map((id) => CARD + id));
    const inColumn = args.droppableContainers.filter((c) => ids.has(String(c.id)));
    if (inColumn.length) {
      const closest = closestCenter({ ...args, droppableContainers: inColumn });
      if (closest.length) return closest;
    }
    return [colHit];
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    setActiveId(String(active.id));
    setDragLists(computed);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    const aid = String(active.id);
    if (!over || !aid.startsWith(CARD)) return;
    const oid = String(over.id);
    const from = columnOf(aid);
    const to = columnOf(oid);
    if (!from || !to || from === to) return;
    const cardId = aid.slice(CARD.length);
    setDragLists((prev) => {
      const cur = prev ?? computed;
      const target = cur[to].filter((id) => id !== cardId);
      let index = target.length;
      if (oid.startsWith(CARD)) {
        const overIndex = target.indexOf(oid.slice(CARD.length));
        const translated = active.rect.current.translated;
        const below = translated && translated.top > over.rect.top + over.rect.height / 2;
        if (overIndex >= 0) index = overIndex + (below ? 1 : 0);
      }
      target.splice(index, 0, cardId);
      return { ...cur, [from]: cur[from].filter((id) => id !== cardId), [to]: target };
    });
  };

  const endDrag = () => {
    setActiveId(null);
    setDragLists(null);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const aid = String(active.id);
    if (!over) return endDrag();

    if (aid.startsWith(COL)) {
      const ids = board.columns.map((c) => c.id);
      const from = ids.indexOf(aid.slice(COL.length));
      const to = ids.indexOf(columnOf(String(over.id)) ?? "");
      if (from >= 0 && to >= 0 && from !== to) actions.saveBoard({ ...board, columns: arrayMove(board.columns, from, to) });
      return endDrag();
    }

    const cardId = aid.slice(CARD.length);
    const col = columnOf(aid);
    const card = cardById.get(cardId);
    if (!col || !card) return endDrag();

    let list = listsRef.current[col];
    const oid = String(over.id);
    if (oid.startsWith(CARD) && columnOf(oid) === col) {
      const from = list.indexOf(cardId);
      const to = list.indexOf(oid.slice(CARD.length));
      if (from !== to) list = arrayMove(list, from, to);
    }

    // The lists on screen only hold the cards the filters show: places are worked out
    // in the whole column, so the hidden ones keep theirs (TOD-159).
    const column = board.columns.find((c) => c.id === col);
    const columnIds = board.columns.map((c) => c.id);
    const inColumn = cards.filter((c) => (columnIds.includes(c.columnId) ? c.columnId : columnIds[0]) === col).sort(byOrder);
    const whole = column ? orderColumn(inColumn, column, board).map((c) => c.id) : inColumn.map((c) => c.id);
    // The column as it is after the drop: the moved cards are in it even coming from another one.
    const plan = (wanted: string[], moved: string[]) => {
      if (!column) return { ids: wanted, waits: null };
      const here = [...inColumn.filter((c) => !moved.includes(c.id)), ...moved.map((id) => cardById.get(id)!).filter(Boolean).map((c) => ({ ...c, columnId: col }))];
      return dropPlan(here, wanted, moved, column, board);
    };
    const explain = (waits: { card: string; on: string } | null) => {
      const name = (id: string) => (cardById.has(id) ? (refOf(board, cardById.get(id)!) ?? cardById.get(id)!.title) : id);
      if (waits) setHeldBelow(t("board.heldBelow", { card: name(waits.card), on: name(waits.on) }));
    };

    // A selected card takes the other selected cards along: all of them land
    // where it was dropped, in the order they had on the board.
    const group = groupOf(cardId);
    if (group.length > 1) {
      const dropped = withHidden(whole, dropTogether({ ...listsRef.current, [col]: list }, group, cardId, col)[col], group);
      const { ids: together, waits } = plan(dropped, group);
      explain(waits);
      for (const [id, order] of blockOrders(together, group, (id) => (group.includes(id) ? undefined : cardById.get(id)?.order))) {
        const c = cardById.get(id);
        if (c && (c.columnId !== col || c.order !== order)) actions.saveCard({ ...c, columnId: col, order });
      }
      return endDrag();
    }

    const unchanged = card.columnId === col && list.join() === (computed[col] ?? []).join();
    if (!unchanged) {
      // In a kept-sorted column, the drop only places the card among those its sort ties it with.
      const cardOf = (id: string) => (id === cardId ? card : cardById.get(id));
      const { ids: placedList, waits } = plan(withHidden(whole, list, [cardId]), [cardId]);
      explain(waits);
      const among = column ? tiedWith(placedList, cardId, cardOf, column, board) : placedList;
      // Dropped elsewhere in its own column, but its sort puts it back where it was: nothing to write.
      if (column && card.columnId === col && among.join() === tiedWith(plan(whole, [cardId]).ids, cardId, cardOf, column, board).join()) return endDrag();
      const updates = new Map(reorder(among, cardId, (id) => cardById.get(id)?.order));
      // A card dropped in another column changes even if its position number doesn't.
      if (!updates.has(cardId)) updates.set(cardId, card.order);
      for (const [id, order] of updates) {
        const c = cardById.get(id);
        if (c) actions.saveCard({ ...c, columnId: col, order });
      }
    }
    endDrag();
  };

  // The cards a drag of `cardId` moves: the selection, if the card is in it (board order first,
  // then selected cards a filter hides); else that card alone.
  const groupOf = (cardId: string): string[] => {
    if (!selection.has(cardId) || selection.size < 2) return [cardId];
    const shown = boardOrder.filter((id) => selection.has(id));
    return [...shown, ...cards.filter((c) => selection.has(c.id) && !shown.includes(c.id)).map((c) => c.id)];
  };

  const topOf = (columnId: string, except: ReadonlySet<string>) =>
    cards.filter((c) => c.columnId === columnId && !except.has(c.id)).reduce((m, c) => Math.min(m, c.order), 0);
  const nextOrder = (columnId: string) =>
    cards.filter((c) => c.columnId === columnId).reduce((m, c) => Math.max(m, c.order), -1) + 1;

  // Numbers count archived cards too, so an id is never given twice.
  const addCard = (columnId: string, title: string) =>
    actions.newCard(board, columnId, title, nextOrder(columnId), nextNumber(allCards, board.archivedNumber));

  const [keyError, setKeyError] = useState(false);
  const saveKey = (input: string) => {
    const key = cleanKey(input);
    const ok = !!key && !otherKeys.some((k) => k.toUpperCase() === key);
    setKeyError(!ok);
    // The key it leaves stays its own, as a former key: old short ids still lead here (TOD-277).
    if (ok && key !== board.key) actions.saveBoard(withKey(board, key));
  };

  // Opens the editor on a blank card in the first column; it is written on save.
  const startCard = () => {
    const first = board.columns[0];
    if (first) setNewCard(actions.draftCard(board, first.id, "", nextOrder(first.id), nextNumber(allCards, board.archivedNumber)));
  };
  // Every card of a board, archived ones included (numbers count them).
  const cardsOf = (boardId: string) =>
    boardId === board.id ? allCards : [...index.values()].filter((l) => l.board.id === boardId).map((l) => l.card);
  /**
   * Writes the new card on the board picked, with its number, at the bottom of whichever
   * column was picked (or where it was opened), then what was gathered with it: the links
   * back on the other cards, the first comment, the files. One action for undo, but for
   * the files, written once read.
   */
  const createNewCard = (card: Card, { files, comment }: NewCardExtras) => {
    const opened = newCard && card.boardId === newCard.boardId ? { columnId: newCard.columnId, order: newCard.order } : null;
    const saved = placed(card, cardsOf(card.boardId), opened, allBoards.find((b) => b.id === card.boardId)?.archivedNumber);
    actions.saveCard(saved);
    for (const other of linkedBack(saved, index)) actions.saveCard(other);
    if (comment.trim()) actions.addComment(saved, comment.trim());
    for (const file of files) {
      actions.addAttachment(saved, file).catch((e) => {
        if (saved.boardId !== board.id) return;
        setNotice(t("cardModal.attachFailed", { name: file.name, error: e instanceof Error ? e.message : String(e) }));
        setOpenCardId(saved.id);
      });
    }
  };
  /** A card made of a checklist item of the new card: at the bottom of the first column of its board. */
  const itemCardOfNew = (text: string) => {
    const target = newCardBoard;
    const first = target.columns[0];
    const list = cardsOf(target.id);
    const order = list.filter((c) => c.columnId === first?.id && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
    return actions.newCard(target, first?.id ?? "", text, order, nextNumber(list, target.archivedNumber));
  };
  /** A card made of a question or a review of the board's plugin (TOD-339): at the bottom of the first column, then opened. */
  const cardFromTopic = (title: string, description: string) => {
    const first = board.columns[0];
    if (!first) return;
    const order = cards.filter((c) => c.columnId === first.id && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
    const card = { ...actions.draftCard(board, first.id, clipTitle(title), order, nextNumber(cards, board.archivedNumber)), description };
    actions.saveCard(card);
    openFromBoard(card.id);
  };
  const closeNewCard = () => {
    setNewCard(null);
    setNewCardBoardId(null);
  };

  const addColumn = () => {
    const name = newColumn.trim();
    if (!name) return;
    actions.saveBoard({ ...board, columns: [...board.columns, { id: uid(), name }] });
    setNewColumn("");
  };

  const updateColumn = (columnId: string, patch: Partial<Column>) =>
    actions.saveBoard({ ...board, columns: board.columns.map((c) => (c.id === columnId ? { ...c, ...patch } : c)) });

  // A column's sort. Back to « by hand »: the cards keep the place they had, their order rewritten to it.
  const setColumnSort = (column: (typeof board.columns)[number], sort: ColumnSort) => {
    if (sort === "manual" && columnSort(column) !== "manual") {
      orderColumn(cards.filter((c) => c.columnId === column.id), column, board).forEach((c, i) => {
        if (c.order !== i) actions.saveCard({ ...c, order: i });
      });
    }
    updateColumn(column.id, { sort });
  };

  // The same object at every render: a column is only drawn again for its own cards (TOD-252).
  const columnActions = useStableActions<ColumnActions>({
    add: addCard,
    update: updateColumn,
    sort: setColumnSort,
    remove: (columnId) => actions.deleteColumn(board, columnId, cards),
    select: (columnId) => setSelection((s) => new Set([...s, ...(lists[columnId] ?? [])])),
  });

  const togglePriority = (id: string) =>
    setPriorityFilter((f) => (f.includes(id) ? f.filter((p) => p !== id) : [...f, id]));

  const toggleFilter = (labelId: string) =>
    setLabelFilter((f) => (f.includes(labelId) ? f.filter((l) => l !== labelId) : [...f, labelId]));

  // The board's order, column by column: what a Shift range follows and moved cards keep.
  const boardOrder = board.columns.flatMap((c) => lists[c.id] ?? []);
  // Cards archived or gone elsewhere drop out of the selection.
  const selected = cards.filter((c) => selection.has(c.id));
  const selectCard = useStable((id: string, range: boolean) => {
    // Read now: React may run the update below only after the anchor has moved.
    const from = anchor.current;
    setSelection((s) => (range ? withRange(s, boardOrder, from, id) : toggled(s, id)));
    anchor.current = id;
  });
  const clearSelection = () => {
    setSelection(new Set());
    setPicking(false);
    anchor.current = null;
  };
  const openFromBoard = useStable((id: string) => {
    if (picking) return selectCard(id, false);
    clearSelection();
    setOpenCardId(id);
  });
  useEffect(() => {
    if (!selection.size) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".modal") && clearSelection();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection.size]);
  const toTake = takeColumn(board.columns);
  const givenUp = board.columns.find((c) => columnRole(c) === "abandoned");
  const otherBoards = allBoards.filter((b) => b.id !== board.id && !b.archivedAt);
  const bulk: BulkActions = {
    toTop:
      toTake &&
      (() => {
        movedOnTop(selected, boardOrder, toTake.id, topOf(toTake.id, selection)).forEach((c) => actions.saveCard(c));
        clearSelection();
      }),
    // The reason goes on each card, where the next audit finds it.
    giveUp:
      givenUp &&
      ((reason: string) => {
        movedTogether(selected, boardOrder, givenUp.id, nextOrder(givenUp.id)).forEach((c) => {
          actions.saveCard(c);
          actions.addComment(c, reason, true);
        });
        clearSelection();
      }),
    moveToBoard: (boardId: string) => {
      const target = otherBoards.find((b) => b.id === boardId);
      if (!target) return;
      for (const c of movedTogether(selected, boardOrder, "", 0).map((m) => cardById.get(m.id)!)) {
        const columnId = sameColumn(board.columns.find((x) => x.id === c.columnId), target);
        if (columnId) actions.moveCardToBoard(c, {}, target, columnId).catch((e) => setHeldBelow(`${c.title} : ${e instanceof Error ? e.message : String(e)}`));
      }
      clearSelection();
    },
    move: (columnId: string) =>
      movedTogether(selected, boardOrder, columnId, nextOrder(columnId)).forEach((c) => actions.saveCard(c)),
    addLabel: (labelId: string) =>
      selected.filter((c) => !c.labels.includes(labelId)).forEach((c) => actions.saveCard({ ...c, labels: [...c.labels, labelId] })),
    removeLabel: (labelId: string) =>
      selected.filter((c) => c.labels.includes(labelId)).forEach((c) => actions.saveCard({ ...c, labels: c.labels.filter((l) => l !== labelId) })),
    setPriority: (priority: string | null) =>
      selected.filter((c) => c.priority !== priority).forEach((c) => actions.saveCard({ ...c, priority })),
    archive: () => {
      selected.forEach((c) => actions.archiveCard(c));
      clearSelection();
    },
    clear: clearSelection,
  };

  // Board keys: N new card, E open, A archive, arrows from card to card.
  // Read through a ref, so the listener is set once and sees the latest board.
  const keys = useRef({ startCard: () => {}, open: (_id: string) => {}, archive: (_id: string) => {}, columns: [] as string[][], dragging: false, lanes: null as string[][][] | null, bulkArchive: () => {}, selected: 0, selectAll: (_ids: string[]) => {}, extend: (_from: string, _to: string) => {}, select: (_id: string) => {} });
  keys.current = {
    startCard,
    open: openFromBoard,
    archive: (id: string) => {
      const card = cardById.get(id);
      if (card) actions.archiveCard(card);
    },
    columns: board.columns.filter((c) => !c.collapsed).map((c) => lists[c.id] ?? []),
    dragging: !!activeId,
    lanes: laneMode ? laneRows(board, laneMode, lists, cardById).map((row) => row.cells.filter((_, i) => !board.columns[i].collapsed)) : null,
    bulkArchive: bulk.archive,
    selected: selected.length,
    selectAll: (ids: string[]) => setSelection(new Set(ids)),
    extend: (from: string, to: string) => {
      setSelection((s) => extended(s, from, to));
      anchor.current = to;
    },
    select: (id: string) => selectCard(id, false),
  };
  useEffect(() => {
    const onNew = () => keys.current.startCard();
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || isTyping(e.target) || modalOpen()) return;
      const k = keys.current;
      // Ctrl + A: every card shown, those a filter hides or a folded column holds apart.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a" && k.columns.some((c) => c.length)) {
        e.preventDefault();
        k.selectAll(k.columns.flat());
      }
      if (e.ctrlKey || e.metaKey) return;
      const focused = focusedCardId();
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "n") {
        e.preventDefault();
        k.startCard();
      } else if (key === "e" && focused) {
        e.preventDefault();
        k.open(focused);
      } else if (key === "a" && (k.selected || focused)) {
        e.preventDefault();
        if (k.selected) k.bulkArchive();
        else if (focused) {
          // The card next to it takes the focus, so A can be pressed again.
          const after = (["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"] as const)
            .map((dir) => nextCard(k.columns, focused, dir))
            .find((id) => id && id !== focused);
          k.archive(focused);
          setTimeout(() => focusCard(after), 50);
        }
      } else if (key === "x" && focused) {
        e.preventDefault();
        k.select(focused);
      } else if (key.startsWith("Arrow") && !k.dragging) {
        const dir = key as "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
        const target = k.lanes ? nextInLanes(k.lanes, focused, dir) : nextCard(k.columns, focused, dir);
        if (target) {
          e.preventDefault();
          if (e.shiftKey && focused) k.extend(focused, target);
          focusCard(target);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("todoom:new-card", onNew);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("todoom:new-card", onNew);
    };
  }, []);

  const overdue = cards.filter((c) => dueStatus(c.due) === "overdue").length;
  // An archived card opens too (from the search, or a link): its editor offers to put it back.
  const openCard = openCardId
    ? (cardById.get(openCardId) ?? waiting.find((c) => c.id === openCardId) ?? archived.find((c) => c.id === openCardId))
    : undefined;
  const dragTexts = useDragAccessibility((id) => {
    const card = id.startsWith(CARD) ? cardById.get(id.slice(CARD.length)) : undefined;
    if (card) return t("drag.card", { title: card.title });
    return t("drag.column", { name: board.columns.find((c) => id === `${COL}${c.id}`)?.name ?? "" });
  });
  const activeCard = activeId?.startsWith(CARD) ? cardById.get(activeId.slice(CARD.length)) : undefined;
  // How many cards the drag carries: more than one when the dragged card is in the selection.
  const dragGroup = activeCard && selection.has(activeCard.id) ? selection.size : 0;
  // Who works on the board (TOD-208): an empty text takes the field away.
  const saveWorkingOn = (text: string) => {
    const { workingOn: _old, ...rest } = board;
    actions.saveBoard(text ? { ...rest, workingOn: text } : rest);
  };
  const activeColumn = activeId?.startsWith(COL) ? board.columns.find((c) => c.id === activeId.slice(COL.length)) : undefined;
  const filter: BoardFilter = { query, labels: labelFilter, priorities: priorityFilter, due: dueFilter, parent: parentFilter ?? undefined };
  const filtering = isFiltering(filter);
  const parentCard = parentFilter ? index.get(parentFilter) : undefined;
  const parentName = (parentCard && (refOf(parentCard.board, parentCard.card) ?? parentCard.card.title)) ?? "?";
  const searchBox = useRef<HTMLInputElement>(null);
  const clearFilters = () => {
    setQuery("");
    setLabelFilter([]);
    setPriorityFilter([]);
    setDueFilter("");
    setParentFilter(null);
    // The button goes with the banner: the keyboard isn't left nowhere.
    searchBox.current?.focus();
  };

  return (
    <div className={`board ${dragGroup > 1 ? "group-drag" : ""}`}>
      <header className={`board-head ${filtering ? "filtering" : ""}`}>
        <div className="board-title-row">
          <InlineEdit value={board.name} onSave={(name) => actions.saveBoard({ ...board, name })} className="board-title" label={t("ui.boardName")} />
          {board.key && (
            <span className={`board-key ${keyError ? "invalid" : ""}`} title={keyError ? t("board.keyInvalid") : t("board.keyTitle", { key: board.key })}>
              <InlineEdit value={board.key} onSave={saveKey} label={t("ui.boardKey")} />
            </span>
          )}
          <span className="board-stats" title={t("card.selectHint")}>
            {tn("board.cards", cards.length)}
            {overdue > 0 && <span className="stat-overdue"> · {t("board.overdue", { n: overdue })}</span>}
            {weekly.some((w) => w.count > 0) && (
              <span
                className="stat-done"
                title={[t("board.doneWeeksTitle"), ...weekly.map((w) => `${formatDue(w.week)} : ${w.count}`).reverse()].join("\n")}
              >
                {" · "}
                {t("board.doneThisWeek", { n: weekly[weekly.length - 1].count })}
              </span>
            )}
          </span>
          {waiting.length > 0 && <WaitingMenu cards={waiting} column={board.columns[0]?.name ?? ""} onOpen={setOpenCardId} />}
          <AgentStatusChips agents={agents} cardById={cardById} refOf={(c) => refOf(board, c)} />
          <WorkingOn value={board.workingOn ?? ""} onSave={(text) => saveWorkingOn(text)} />
        </div>
        <button className={`board-context-line ${board.description ? "" : "empty"}`} onClick={() => setShowContext(true)} title={t("board.contextTitle")}>
          {contextSummary(board.description) ?? t("board.contextEmpty")}
        </button>
        <div className="board-tools">
          <button className="btn-primary" onClick={startCard} disabled={!board.columns.length} title={t("board.newCardTitle")}>
            {t("board.newCard")}
          </button>
          <button className={`btn-ghost touch-only ${picking ? "on" : ""}`} aria-pressed={picking} onClick={() => (picking ? clearSelection() : setPicking(true))} title={t("board.pickTitle")}>
            {t("board.pick")}
          </button>
          <input aria-label={t("board.search")}
            ref={searchBox}
            className="search"
            placeholder={t("board.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select aria-label={t("lanes.pick")} className={`due-filter ${laneMode ? "on" : ""}`} value={laneMode} onChange={(e) => changeLaneMode(e.target.value as LaneMode)}>
            <option value="">{t("lanes.none")}</option>
            <option value="priority">{t("lanes.priority")}</option>
            <option value="label">{t("lanes.label")}</option>
          </select>
          <select
            className={`due-filter ${dueFilter ? "on" : ""}`}
            value={dueFilter}
            onChange={(e) => setDueFilter(e.target.value as DueFilter)}
            aria-label={t("dueFilter.all")}
          >
            <option value="">{t("dueFilter.all")}</option>
            {DUE_FILTERS.map((d) => (
              <option key={d} value={d}>
                {t(`dueFilter.${d}`)}
              </option>
            ))}
          </select>
          <div className="label-filters">
            {priorities.map((p) => (
              <button
                key={p.id}
                aria-pressed={priorityFilter.includes(p.id)}
                className={`filter-chip priority-chip ${priorityFilter.includes(p.id) ? "on" : ""}`}
                style={{ "--chip": p.color } as React.CSSProperties}
                onClick={() => togglePriority(p.id)}
                title={t("card.priority", { name: p.name })}
              >
                {p.name}
              </button>
            ))}
            {priorities.length > 0 && board.labels.length > 0 && <span className="filter-sep" />}
            {board.labels.map((l) => (
              <button
                key={l.id}
                aria-pressed={labelFilter.includes(l.id)}
                className={`filter-chip ${labelFilter.includes(l.id) ? "on" : ""}`}
                style={{ "--chip": l.color } as React.CSSProperties}
                onClick={() => toggleFilter(l.id)}
              >
                {l.name}
              </button>
            ))}
            {parentFilter && (
              <button className="filter-chip on" aria-pressed onClick={() => setParentFilter(null)} title={t("parts.filterClear")}>
                {t("parts.filterChip", { name: parentName })} ✕
              </button>
            )}
            {filtering && (
              <SaveView
                onSave={(name, everyBoard) =>
                  onSaveView(viewOf(uid(), name, board, { query, labels: labelFilter, priorities: priorityFilter, due: dueFilter, parent: parentFilter ?? undefined }, everyBoard))
                }
              />
            )}
          </div>
          <button className="btn-ghost" onClick={() => setShowLabels(true)}>
            {t("board.labels")}
          </button>
          <button className="btn-ghost" onClick={() => setShowContext(true)} title={t("board.contextTitle")}>
            {t("board.context")}
          </button>
          <button className={`btn-ghost ${showSheet ? "on" : ""}`} onClick={() => setShowSheet((v) => !v)} title={t("sheet.buttonTitle")} aria-pressed={showSheet}>
            {t("sheet.button")}
          </button>
          {hasReviews && (
            <button className={`btn-ghost ${showReviews ? "on" : ""}`} onClick={toggleReviews} title={t("reviews.buttonTitle")} aria-pressed={showReviews}>
              {t("reviews.button")}
            </button>
          )}
          <ExportMenu board={board} cards={cards} info={info} boards={allBoards} />
          <button className="btn-ghost" onClick={() => setShowGraph(true)} title={t("graph.buttonTitle")}>
            {t("graph.button")}
          </button>
          <button className="btn-ghost" onClick={onOpenMetrics} title={t("metrics.boardTitle")}>
            {t("metrics.button")}
          </button>
          <button className="btn-ghost" onClick={() => setShowArchive(true)} title={t("board.archivesTitle")}>
            {t("board.archives")}{archived.length > 0 && ` (${archived.length})`}
          </button>
          <DangerButton
            onConfirm={() => actions.trashBoard(board)}
            confirmLabel={t("board.trashQ")}
            title={t("board.trashTitle", { days: TRASH_DAYS })}
          >
            {t("board.trash")}
          </DangerButton>
        </div>
        {filtering && (
          <FilterBanner
            hidden={Object.values(hidden).reduce((n, of) => n + of, 0)}
            total={cards.length}
            names={filterNames(filter, board.labels, priorities, parentName)}
            onClear={clearFilters}
          />
        )}
      </header>

      <div className="board-body">
      {showSheet ? (
        <Suspense fallback={null}>
        <ProjectSheet
          board={board}
          boards={allBoards}
          info={info}
          life={projectLife(board, allCards, comments, weekly)}
          onSave={(section, fields) => actions.saveBoardInfo(board.id, section, fields)}
          onOpenContext={() => setShowContext(true)}
          onShowReviews={() => !showReviews && toggleReviews()}
        />
        </Suspense>
      ) : laneMode ? (
        <LanesView
          board={board}
          mode={laneMode}
          lists={lists}
          cardById={cardById}
          blockers={blockers}
          comments={comments}
          selectedIds={selection}
          picking={picking}
          onOpen={openFromBoard}
          onSelect={selectCard}
        />
      ) : (
      <DndContext
        sensors={sensors}
        accessibility={dragTexts}
        collisionDetection={collision}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={endDrag}
      >
        <div className="columns">
          <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
            {board.columns.map((col) => (
              <ColumnView
                key={col.id}
                column={col}
                cards={columnCards.get(col.id)!}
                labels={board.labels}
                priorities={priorities}
                blockers={blockers}
                checklistDone={doneItems}
                parts={parts}
                boardKey={board.key}
                comments={comments}
                attachments={attachments}
                unsavedIds={unsavedIds}
                onOpen={openFromBoard}
                selectedIds={selection}
                onSelect={selectCard}
                actions={columnActions}
                colorFor={colorFor}
                total={totals.get(col.id) ?? 0}
                hidden={hidden[col.id] ?? 0}
                dragged={activeCard?.id}
              />
            ))}
          </SortableContext>
          <div className="add-column">
            <input aria-label={t("board.newColumn")}
              placeholder={t("board.newColumn")}
              value={newColumn}
              onChange={(e) => setNewColumn(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addColumn()}
            />
            {newColumn.trim() && (
              <button className="btn-primary" onClick={addColumn}>
                {t("common.add")}
              </button>
            )}
          </div>
        </div>
        <DragOverlay>
          {activeCard && (
            <div
              className={`card overlay ${colorOf(cardColor(board, activeCard)).className} ${dragGroup > 1 ? "stacked" : ""}`}
              style={colorOf(cardColor(board, activeCard)).style}
              data-count={dragGroup > 1 ? tn("board.dragCount", dragGroup) : undefined}
            >
              <CardBody
                card={activeCard}
                cardRef={refOf(board, activeCard)}
                labels={board.labels}
                priorities={priorities}
                blockers={blockers.get(activeCard.id)}
              />
            </div>
          )}
          {activeColumn && <ColumnPreview column={activeColumn} count={lists[activeColumn.id]?.length ?? 0} />}
        </DragOverlay>
      </DndContext>
      )}
      {hasReviews && showReviews && (
        <ReviewsPanel
          board={board}
          cards={cards}
          onOpenCard={openFromBoard}
          onNewCard={cardFromTopic}
          onEditRepo={() => setShowContext(true)}
          onClose={toggleReviews}
        />
      )}
      </div>

      {openCard && (
        <CardWindow
          key={openCard.id}
          card={openCard}
          board={board}
          boardCards={allCards}
          boards={allBoards}
          actions={actions}
          index={index}
          comments={comments}
          history={history}
          attachments={attachments}
          templates={templates}
          onSaveTemplates={onSaveTemplates}
          notice={notice}
          onClose={() => (setOpenCardId(null), setNotice(null))}
          onOpenCard={openLinked}
          onFilterParts={() => (setParentFilter(openCard.id), setOpenCardId(null))}
        />
      )}
      {newCard && (
        <CardModal
          templates={templates}
          onSaveTemplates={onSaveTemplates}
          key={newCard.id}
          card={newCard}
          board={newCardBoard}
          isNew
          onSave={() => {}}
          onClose={closeNewCard}
          onManageLabels={() => setShowLabels(true)}
          create={{
            index,
            boards: allBoards.filter((b) => !b.archivedAt && b.columns.length > 0),
            onPickBoard: setNewCardBoardId,
            number: nextNumber(cardsOf(newCardBoard.id), newCardBoard.archivedNumber),
            onOpen: openLinked,
            claim: actions.claimHere,
            onItemToCard: itemCardOfNew,
            onCreate: createNewCard,
          }}
        />
      )}
      {selected.length > 0 && <BulkBar board={board} boards={otherBoards} count={selected.length} actions={bulk} />}
      {showContext && (
        <BoardContext board={board} onSave={actions.saveBoard} onClose={() => setShowContext(false)} onOpenSheet={() => setShowSheet(true)} />
      )}
      {heldBelow && (
        <div className="undo-toast held-toast" role="status">
          {heldBelow}
        </div>
      )}
      {showLabels && <LabelManager board={newCard ? newCardBoard : board} onSave={actions.saveBoard} onClose={() => setShowLabels(false)} />}
      {showGraph && (
        <Suspense fallback={null}>
          <DependencyGraph board={board} index={index} onOpen={openLinked} onClose={() => setShowGraph(false)} />
        </Suspense>
      )}
      {showArchive && (
        <ArchiveModal
          board={board}
          cards={archived}
          onRestore={(card) => actions.restoreCard(board, card, allCards)}
          onDelete={actions.deleteCard}
          loadCold={loadCold}
          onRestoreCold={(card, cold) => actions.restoreColdCard(board, card, cold, allCards)}
          onDeleteCold={actions.deleteColdCard}
          onClose={() => setShowArchive(false)}
        />
      )}
    </div>
  );
}

/** « ⟳ 2 à venir »: the next cards of routines, still off the board until a few days before they are due. */
function WaitingMenu({ cards, column, onOpen }: { cards: Card[]; column: string; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="sort-menu waiting-menu" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="btn-ghost small" onClick={() => setOpen((o) => !o)} title={t("repeat.waitingTitle", { column })} aria-expanded={open}>
        {tn("repeat.waitingCount", cards.length)}
      </button>
      {open && (
        <div className="sort-options waiting-options" role="menu">
          {cards.map((c) => (
            <button key={c.id} role="menuitem" onClick={() => (setOpen(false), onOpen(c.id))}>
              <span className="waiting-title">{c.title}</span>
              <span className="muted">{t("repeat.comesBack", { date: formatDue(c.wakeOn!) })}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/**
 * Who works on the board, at the right of its title (TOD-208): a line the user writes
 * (« PC-Main + Claude »), seen on every computer. Empty, it only shows while the mouse
 * is on the header. Enter or leaving the field saves it; Escape doesn't.
 */
function WorkingOn({ value, onSave }: { value: string; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <button className={`working-on ${value ? "" : "empty"}`} onClick={() => setDraft(value)} title={t("board.workingOnTitle")}>
        {value ? `👥 ${value}` : t("board.workingOnEmpty")}
      </button>
    );
  }
  const commit = () => {
    setDraft(null);
    const text = draft.replace(/\s+/g, " ").trim();
    if (text !== value) onSave(text);
  };
  return (
    <input
      className="working-on-input"
      autoFocus
      maxLength={LIMITS.name}
      value={draft}
      placeholder={t("board.workingOnPlaceholder")}
      aria-label={t("board.workingOnTitle")}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );
}
