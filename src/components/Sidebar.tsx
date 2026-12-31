import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { importFile, ImportError, type ImportedBoard } from "../lib/importer";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { useDragAccessibility, useDragSensors, translate } from "../lib/dnd";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import type { Board, BoardCategory, Card, Presence } from "../types";
import { dropBoard, dropCategory, groupBoards, headerItem, headerOf, loadFolded, nameProblem, saveFolded, sidebarItems, workLeftOf, type BoardGroup } from "../lib/categories";
import type { FileIssue, SyncStatus, WriteFailure } from "../lib/store";
import { Modal } from "./ui";
import { Markdown } from "./Markdown";
import { TrashModal } from "./TrashModal";
import { DriveLight } from "./DriveLight";
import type { UpdateState } from "../lib/updater";
import { releasePage } from "../lib/missedUpdate";
import { openExternal } from "../lib/open";
import { t, tn } from "../lib/i18n";
import { issueText } from "../lib/doctor";
import { LIMITS } from "../lib/validate";
import { backend } from "../lib/backend";
import type { PreparedImport } from "../lib/importBoard";
import type { SavedView } from "../lib/views";
import { backupAlert, type SnapshotHealth } from "../lib/snapshots";
import { backupText } from "../lib/backupText";
import { formatDateTime } from "../lib/utils";


interface Props {
  boards: Board[];
  trashed: Board[];
  cardsByBoard: Record<string, Card[]>;
  onRestore: (board: Board) => void;
  onPurge: (boardId: string) => void;
  currentId?: string;
  counts: Record<string, number>;
  onSelect: (id: string) => void;
  sweeping: boolean;
  onToggleSweep: () => void;
  onCreate: (name: string, template: string) => void;
  /** A board read from a Trello or GitLab file. */
  /** Returns what couldn't be imported. */
  onImport: (board: ImportedBoard) => PreparedImport["skipped"];
  /** The template chosen in the settings, preselected for a new board. */
  defaultTemplate: string;
  /** A board dragged in the list: its neighbours' ids in their new order, and its category (null: none) when it changes group. */
  onMove: (movedId: string, ids: string[], category: string | null) => void;
  /** The categories of boards (TOD-203), in their order. */
  categories: BoardCategory[];
  /** The category whose page is open, if any. */
  openCategoryId?: string;
  onOpenCategory: (id: string) => void;
  onCreateCategory: (name: string) => void;
  /** The categories in their new order, after one was dragged in the list (TOD-269). */
  onMoveCategories: (categories: BoardCategory[]) => void;
  settingsOpen: boolean;
  myWorkOpen: boolean;
  metricsOpen: boolean;
  calendarOpen: boolean;
  /** The « CI/CD » page (TOD-285); not offered by a server, which has no gh or glab. */
  ciOpen: boolean;
  onOpenCi?: () => void;
  /** The « Activité » page (TOD-72). */
  activityOpen: boolean;
  onOpenActivity: () => void;
  /** Claims that look forgotten (TOD-332). */
  staleCount: number;
  /** Cards late or due today. */
  calendarCount: number;
  onOpenCalendar: () => void;
  onOpenMetrics: () => void;
  onOpenSearch: () => void;
  onShowKeys: () => void;
  /** The conflict journal (TOD-268): its entries, and those since it was last opened. */
  journal?: { total: number; unseen: number };
  onOpenJournal?: () => void;
  myWorkCount: number;
  onOpenMyWork: () => void;
  views: SavedView[];
  openViewId?: string;
  onOpenView: (view: SavedView) => void;
  onDeleteView: (id: string) => void;
  onOpenSettings: () => void;
  onSettings: () => void;
  status: SyncStatus;
  /** Reading the data folder failed. */
  error: string | null;
  unsavedCount: number;
  /** Files Google Drive hasn't downloaded yet. */
  pendingCount: number;
  /** The data folder is slow to answer. */
  slow: boolean;
  failures: WriteFailure[];
  nextRetry: number | null;
  onRetry: () => void;
  dataDir: string;
  others: Presence[];
  /** Every computer that opened Todoom, this one included, and this one's name. */
  presence: Presence[];
  host: string;
  /** Google Drive is found stopped (TOD-300): once per outage. */
  onDriveStopped: () => void;
  issues: FileIssue[];
  /** Why the day's snapshot couldn't be made (TOD-220); null when it was. */
  /** The state of this computer's backups (TOD-259), null until it is known. */
  backups: SnapshotHealth | null;
  version: string | null;
  update: UpdateState;
  onInstallUpdate: () => void;
  /** The version whose installation was started and did not succeed (TOD-198). */
  missedUpdate: string | null;
  onForgetMissedUpdate: () => void;
}

/** « Import (Trello, GitLab)… »: reads the chosen file and makes a board of it. */
function ImportLink({ onImport }: { onImport: Props["onImport"] }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!error) return;
    const id = window.setTimeout(() => setError(null), 20_000);
    return () => window.clearTimeout(id);
  }, [error]);
  const read = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const board = importFile(file.name, await file.text());
      if (!board.cards.length) throw new ImportError("empty");
      const { cards, comments } = onImport(board);
      const left = [cards.length && tn("import.skippedCards", cards.length, { titles: cards.slice(0, 3).map((c) => `« ${c.slice(0, 40)} »`).join(", ") + (cards.length > 3 ? "…" : "") }), comments && tn("import.skippedComments", comments)];
      if (cards.length || comments) setError(t("import.skipped", { what: left.filter(Boolean).join(" ; ") }));
    } catch (e) {
      setError(e instanceof ImportError ? t(`import.error.${e.message}` as "import.error.json") : String(e));
    } finally {
      if (input.current) input.current.value = "";
    }
  };
  return (
    <div className="import-board">
      <button className="link" onClick={() => input.current?.click()} title={t("import.title")}>
        {t("import.link")}
      </button>
      <input ref={input} type="file" accept=".json,.csv" hidden onChange={(e) => read(e.target.files?.[0])} />
      {error && <p className="check-failed">{error}</p>}
    </div>
  );
}

export function Sidebar(props: Props) {
  const { boards, currentId, counts, onSelect, onCreate, onMove, onSettings, status, error, dataDir, others } = props;
  const [showTrash, setShowTrash] = useState(false);
  const [name, setName] = useState("");
  // The distance threshold keeps a plain click selecting the board.
  const sensors = useDragSensors();

  // Categories (TOD-203): those folded here hide their boards; a board dropped among another category's goes into it.
  const groups = useMemo(() => groupBoards(boards, props.categories), [boards, props.categories]);
  const [folded, setFolded] = useState(loadFolded);
  const toggleFold = (id: string) =>
    setFolded((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      saveFolded(next);
      return next;
    });
  // A category being dragged moves as one line: its boards are hidden until it is dropped.
  const [draggedCategory, setDraggedCategory] = useState<string | null>(null);
  const shownFolded = useMemo(() => (draggedCategory ? new Set([...folded, draggedCategory]) : folded), [folded, draggedCategory]);
  const items = sidebarItems(groups, shownFolded);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggedCategory(null);
    if (!over) return;
    if (headerOf(String(active.id))) {
      const order = dropCategory(groups, props.categories, String(active.id), String(over.id));
      if (order) props.onMoveCategories(order);
      return;
    }
    const drop = dropBoard(groups, folded, String(active.id), String(over.id));
    if (drop) onMove(String(active.id), drop.ids, drop.category);
  };

  const dragTexts = useDragAccessibility((id) => {
    const category = groups.groups.find((g) => headerItem(g.category.id) === id);
    return category ? t("drag.category", { name: category.category.name }) : t("drag.board", { name: boards.find((b) => b.id === id)?.name ?? "" });
  });

  // null: the default template from the settings, until another one is picked for this board.
  const [picked, setTemplate] = useState<string | null>(null);
  const template = picked ?? props.defaultTemplate;
  const create = () => {
    const n = name.trim();
    if (!n) return;
    onCreate(n, template);
    setName("");
    setTemplate(null);
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-skull">💀</span>
        <div className="brand-text">
          <span className="brand-name">TODOOM</span>
          <DriveLight dataDir={dataDir} status={status} presence={props.presence} host={props.host} onStopped={props.onDriveStopped} />
        </div>
      </div>

      <button className="global-search-btn" onClick={props.onOpenSearch} title={t("search.openTitle")}>
        {t("search.open")}
      </button>
      <nav className="board-list">
        <button className={`board-link my-work-link ${props.myWorkOpen ? "active" : ""}`} onClick={props.onOpenMyWork} title={t("myWork.linkTitle")}>
          <span className="board-name">{t("myWork.link")}</span>
          {props.myWorkCount > 0 && <span className="count">{props.myWorkCount}</span>}
        </button>
        <button className={`board-link my-work-link ${props.calendarOpen ? "active" : ""}`} onClick={props.onOpenCalendar} title={t("calendar.linkTitle")}>
          <span className="board-name">{t("calendar.link")}</span>
          {props.calendarCount > 0 && <span className="count urgent">{props.calendarCount}</span>}
        </button>
        <button className={`board-link my-work-link ${props.metricsOpen ? "active" : ""}`} onClick={props.onOpenMetrics} title={t("metrics.linkTitle")}>
          <span className="board-name">{t("metrics.link")}</span>
        </button>
        {props.onOpenCi && (
          <button className={`board-link my-work-link ${props.ciOpen ? "active" : ""}`} onClick={props.onOpenCi} title={t("ci.linkTitle")}>
            <span className="board-name">{t("ci.link")}</span>
          </button>
        )}
        <button className={`board-link my-work-link ${props.activityOpen ? "active" : ""}`} onClick={props.onOpenActivity} title={t("activity.linkTitle")}>
          <span className="board-name">{t("activity.link")}</span>
          {props.staleCount > 0 && (
            <span className="count urgent" title={tn("activity.staleCount", props.staleCount)}>
              {props.staleCount}
            </span>
          )}
        </button>
        {props.views.length > 0 && (
          <>
            <div className="section-title">{t("views.title")}</div>
            {props.views.map((view) => (
              <div key={view.id} className="view-link">
                <button className={`board-link ${props.openViewId === view.id ? "active" : ""}`} onClick={() => props.onOpenView(view)}>
                  <span className="board-name">☆ {view.name}</span>
                </button>
                <button className="icon-btn" onClick={() => props.onDeleteView(view.id)} title={t("views.delete")}>
                  ✕
                </button>
              </div>
            ))}
          </>
        )}
        <div className="section-title">{t("sidebar.boards")}</div>
        <DndContext
          sensors={sensors}
          accessibility={dragTexts}
          collisionDetection={closestCenter}
          onDragStart={({ active }) => setDraggedCategory(headerOf(String(active.id)))}
          onDragCancel={() => setDraggedCategory(null)}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={items} strategy={verticalListSortingStrategy}>
            {groups.loose.map((b) => (
              <BoardLink
                key={b.id}
                board={b}
                active={b.id === currentId}
                count={counts[b.id] ?? 0}
                onSelect={() => onSelect(b.id)}
              />
            ))}
            {groups.groups.map((g) => (
              <Fragment key={g.category.id}>
                <CategoryHead
                  group={g}
                  count={workLeftOf(g, counts)}
                  folded={folded.has(g.category.id)}
                  active={g.category.id === props.openCategoryId}
                  holdsCurrent={g.boards.some((b) => b.id === currentId)}
                  onToggle={() => toggleFold(g.category.id)}
                  onOpen={() => props.onOpenCategory(g.category.id)}
                />
                {!shownFolded.has(g.category.id) &&
                  g.boards.map((b) => (
                    <BoardLink
                      key={b.id}
                      board={b}
                      active={b.id === currentId}
                      count={counts[b.id] ?? 0}
                      onSelect={() => onSelect(b.id)}
                      inCategory
                    />
                  ))}
              </Fragment>
            ))}
          </SortableContext>
        </DndContext>
        <input aria-label={t("sidebar.newBoard")}
          className="new-board"
          placeholder={t("sidebar.newBoard")}
          maxLength={LIMITS.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        {name.trim() && (
          <div className="new-board-options">
            <select aria-label={t("sidebar.template")} value={template} onChange={(e) => setTemplate(e.target.value)}>
              <option value="simple">{t("tpl.simple")}</option>
              <option value="dev">{t("tpl.dev")}</option>
              {boards.map((b) => (
                <option key={b.id} value={`copy:${b.id}`}>
                  {t("tpl.copy", { name: b.name })}
                </option>
              ))}
            </select>
            <button className="btn-primary small" onClick={create}>
              {t("tpl.create")}
            </button>
          </div>
        )}
        <NewCategory categories={props.categories} onCreate={props.onCreateCategory} />
        <ImportLink onImport={props.onImport} />
        <button
          className={`board-link sweep-link ${props.sweeping ? "active" : ""}`}
          onClick={props.onToggleSweep}
          disabled={boards.length < 2}
          aria-pressed={props.sweeping}
          title={boards.length < 2 ? t("sweep.needTwo") : props.sweeping ? t("sweep.titleOn") : t("sweep.title")}
        >
          <span className="board-name">{props.sweeping ? t("sweep.stop") : t("sweep.start")}</span>
        </button>
      </nav>

      <footer className="sidebar-foot">
        {props.missedUpdate && props.update.kind !== "installing" && <MissedUpdate version={props.missedUpdate} onForget={props.onForgetMissedUpdate} />}
        <UpdateBanner state={props.update} onInstall={props.onInstallUpdate} />
        <FileIssues issues={props.issues} dataDir={dataDir} />
        {props.backups && backupAlert(props.backups) && (
          <button className="issues-btn" onClick={props.onOpenSettings} title={backupText(props.backups)}>
            {props.backups.problem ? t("backups.failedBadge") : t("backups.staleBadge")}
          </button>
        )}
        {!!props.journal?.total && props.onOpenJournal && (
          <button className={`settings-link journal-link ${props.journal.unseen ? "unseen" : ""}`} onClick={props.onOpenJournal} title={t("journal.buttonTitle")}>
            {t("journal.button", { n: props.journal.unseen || props.journal.total })}
          </button>
        )}
        {others.length > 0 && (
          <div className="presence" title={t("sidebar.presenceTitle")}>
            {t("sidebar.alsoOpenOn", { hosts: others.map((o) => o.host).join(", ") })}
          </div>
        )}
        {(props.pendingCount > 0 || props.slow) && (
          <div className="load-pending" title={t("load.pendingTitle")}>
            ⏳ {props.pendingCount > 0 ? tn("load.pending", props.pendingCount) : t("load.slow")}
          </div>
        )}
        {props.failures.length > 0 ? (
          <WriteFailures failures={props.failures} unsavedCount={props.unsavedCount} nextRetry={props.nextRetry} onRetry={props.onRetry} />
        ) : (
          (error || status === "error") && (
            <div className="sync sync-error" title={error ?? undefined}>
              <span className="dot" /> {error ? t("status.readError") : t("status.error")}
              {error && <p className="sync-why">{error}</p>}
            </div>
          )
        )}
        {props.backups?.last && (
          <button className="data-dir" onClick={props.onOpenSettings} title={backupText(props.backups)}>
            💾 <span>{t("backups.short", { date: formatDateTime(props.backups.last.at) })}</span>
          </button>
        )}
        <button className="data-dir" onClick={onSettings} title={t(backend.kind === "http" ? "settings.dataDirServed" : "sidebar.changeDataDir")}>
          📁 <span>{dataDir}</span>
        </button>
        {props.trashed.length > 0 && (
          <button className="settings-link" onClick={() => setShowTrash(true)}>
            {t("sidebar.trash", { n: props.trashed.length })}
          </button>
        )}
        {showTrash && (
          <TrashModal
            boards={props.trashed}
            cardsByBoard={props.cardsByBoard}
            onRestore={props.onRestore}
            onPurge={props.onPurge}
            onClose={() => setShowTrash(false)}
          />
        )}
        <button className="settings-link" onClick={props.onShowKeys} title={t("sidebar.keysTitle")}>
          ⌨ ?
        </button>
        <button className={`settings-link ${props.settingsOpen ? "active" : ""}`} onClick={props.onOpenSettings}>
          {t("sidebar.settings")}
        </button>
        {props.version && <div className="app-version">Todoom v{props.version}</div>}
      </footer>
    </aside>
  );
}

/** Changes the disk refused: which file, which error, when the next attempt is. */
function WriteFailures({
  failures,
  unsavedCount,
  nextRetry,
  onRetry,
}: {
  failures: WriteFailure[];
  unsavedCount: number;
  nextRetry: number | null;
  onRetry: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const seconds = nextRetry ? Math.max(0, Math.ceil((nextRetry - now) / 1000)) : null;
  const n = unsavedCount;
  return (
    <div className="write-failures">
      <div className="write-failures-title">
        {tn("failures.unsaved", n)}
      </div>
      <ul>
        {failures.slice(0, 3).map((f) => (
          <li key={f.path} title={`${f.path}\n${f.error}`}>
            <code>{f.path}</code>
            <span>{f.error}</span>
          </li>
        ))}
        {failures.length > 3 && <li className="muted">{t("failures.more", { n: failures.length - 3 })}</li>}
      </ul>
      <div className="write-failures-actions">
        <span className="muted">{seconds !== null && t("failures.retryIn", { s: seconds })}</span>
        <button className="btn-ghost small" onClick={onRetry}>
          {t("common.retry")}
        </button>
      </div>
    </div>
  );
}

function FileIssues({ issues, dataDir }: { issues: FileIssue[]; dataDir: string }) {
  const [open, setOpen] = useState(false);
  if (!issues.length) return null;
  const n = issues.length;
  return (
    <>
      <button className="issues-btn" onClick={() => setOpen(true)} title={t("issues.buttonTitle")}>
        {tn("issues.count", n)}
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} className="issues-modal">
          <div className="modal-head">
            <h3>{t("issues.title")}</h3>
            <button className="icon-btn" onClick={() => setOpen(false)} title={t("common.closeEsc")}>
              ✕
            </button>
          </div>
          <p className="muted">
            {t("issues.introBefore")} <code>{dataDir}</code> {t("issues.introAfter")}
          </p>
          <ul className="issues-list">
            {issues.map((i) => (
              <li key={i.path + i.reason.code}>
                <code>{i.path}</code>
                <span>{issueText(i.reason)}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  );
}

/** The last update was started but the app is still in the old version: how to install it by hand. */
function MissedUpdate({ version, onForget }: { version: string; onForget: () => void }) {
  return (
    <div className="update-missed" role="status">
      <span>{t("update.missed", { version })}</span>
      <button className="icon-btn" onClick={onForget} title={t("update.missedForget")} aria-label={t("update.missedForget")}>
        ✕
      </button>
      <button className="link" onClick={() => openExternal(releasePage(version))} title={t("update.missedTitle")}>
        {t("update.missedPage")}
      </button>
    </div>
  );
}

function UpdateBanner({ state, onInstall }: { state: UpdateState; onInstall: () => void }) {
  const [reading, setReading] = useState(false);
  switch (state.kind) {
    case "available":
      return (
        <>
          {/* A release with notes is read before it is installed (TOD-125). */}
          <button className="update-btn" onClick={state.notes ? () => setReading(true) : onInstall}>
            {t("update.available", { version: state.version })}
          </button>
          {reading && state.notes && (
            <Modal onClose={() => setReading(false)} className="update-notes-modal">
              <div className="modal-head">
                <h3>{t("update.notesTitle", { version: state.version })}</h3>
                <button className="icon-btn" onClick={() => setReading(false)} title={t("common.closeEsc")}>
                  ✕
                </button>
              </div>
              <div className="update-notes">
                <Markdown text={state.notes} />
              </div>
              <div className="modal-foot">
                <button className="btn-ghost" onClick={() => setReading(false)}>
                  {t("update.later")}
                </button>
                <button
                  className="btn-primary"
                  onClick={() => {
                    setReading(false);
                    onInstall();
                  }}
                >
                  {t("update.installNow")}
                </button>
              </div>
            </Modal>
          )}
        </>
      );
    case "installing":
      return (
        <div className="update-progress">
          {state.newer && <div role="status">{t("update.newer", { version: state.newer.version })}</div>}
          {t("update.installing")}{state.progress !== null && ` ${Math.round(state.progress * 100)} %`}
          {state.newer?.notes && (
            <details className="update-notes">
              <summary>{t("update.newerNotes")}</summary>
              <Markdown text={state.newer.notes} />
            </details>
          )}
        </div>
      );
    case "gone":
      return (
        <div className="muted" role="status">
          {t("update.gone", { version: state.version })}
        </div>
      );
    case "error":
      return (
        <button className="update-error" onClick={onInstall} title={state.message}>
          {t("update.failed")}
        </button>
      );
    default:
      return null;
  }
}

/**
 * A category's line in the list (TOD-203): its arrow folds it, its name opens its page. The work left
 * on its boards, added up; the ✓ when all of it is done; nothing on a category without boards.
 * A drop target for the boards, and dragged by its name to change the categories' order (TOD-269).
 */
function CategoryHead({ group, count, folded, active, holdsCurrent, onToggle, onOpen }: {
  group: BoardGroup;
  count: number;
  folded: boolean;
  active: boolean;
  /** The board shown is in it: said on the line while it is folded. */
  holdsCurrent: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isOver, isDragging } = useSortable({
    id: headerItem(group.category.id),
    attributes: { roleDescription: t("drag.role") },
  });
  const done = group.boards.length > 0 && count === 0;
  const name = group.category.name;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: translate(transform), transition }}
      className={`category-head ${done ? "done" : ""} ${active ? "active" : ""} ${folded && holdsCurrent ? "holds-current" : ""} ${isOver ? "drop-over" : ""} ${isDragging ? "dragging" : ""}`}
    >
      <button className="category-fold" onClick={onToggle} aria-expanded={!folded} title={t(folded ? "category.unfold" : "category.fold", { name })}>
        {folded ? "▸" : "▾"}
      </button>
      <button
        className="category-link"
        onClick={onOpen}
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        title={group.boards.length ? (count ? tn("category.workLeft", count, { boards: group.boards.length }) : t("category.allDone")) : t("category.emptyTitle")}
      >
        <span className="board-link-name">{name}</span>
        {group.boards.length > 0 && (count > 0 ? <span className="count">{count}</span> : <span className="done-mark" aria-hidden="true">✓</span>)}
      </button>
    </div>
  );
}

/** « + Nouvelle catégorie »: a field in its place until a name is given or Escape. */
function NewCategory({ categories, onCreate }: { categories: BoardCategory[]; onCreate: (name: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null)
    return (
      <div className="import-board">
        <button className="link" onClick={() => setName("")} title={t("category.newTitle")}>
          {t("category.new")}
        </button>
      </div>
    );
  const problem = name.trim() ? nameProblem(categories, name) : null;
  const create = () => {
    if (!name.trim() || problem) return;
    onCreate(name.trim());
    setName(null);
  };
  return (
    <div className="new-category">
      <input aria-label={t("category.namePlaceholder")}
        className="new-board"
        autoFocus
        placeholder={t("category.namePlaceholder")}
        maxLength={LIMITS.name}
        value={name}
        aria-invalid={!!problem}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") create();
          else if (e.key === "Escape") {
            e.preventDefault();
            setName(null);
          }
        }}
        onBlur={() => !name.trim() && setName(null)}
      />
      {problem && <p className="check-failed">{t("category.taken")}</p>}
    </div>
  );
}

/** A board of the list, with the work left on it; dimmed when everything is done (TOD-174). */
function BoardLink({ board, active, count, onSelect, inCategory = false }: { board: Board; active: boolean; count: number; onSelect: () => void; inCategory?: boolean }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: board.id, attributes: { roleDescription: t("drag.role") } });

  return (
    <button
      ref={setNodeRef}
      style={{ transform: translate(transform), transition }}
      className={`board-link ${count ? "" : "done"} ${active ? "active" : ""} ${isDragging ? "dragging" : ""} ${inCategory ? "in-category" : ""}`}
      {...attributes}
      {...listeners}
      title={count ? tn("sidebar.workLeft", count) : t("sidebar.allDone")}
      onClick={onSelect}
    >
      <span className="board-link-name">{board.name}</span>
      {count > 0 ? <span className="count">{count}</span> : <span className="done-mark" aria-hidden="true">✓</span>}
    </button>
  );
}
