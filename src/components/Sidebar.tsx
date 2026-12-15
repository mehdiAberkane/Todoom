import { useEffect, useRef, useState } from "react";
import { importFile, ImportError, type ImportedBoard } from "../lib/importer";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { useDragSensors } from "../lib/dnd";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Board, Card, Presence } from "../types";
import type { FileIssue, SyncStatus, WriteFailure } from "../lib/store";
import { Modal } from "./ui";
import { Markdown } from "./Markdown";
import { TrashModal } from "./TrashModal";
import type { UpdateState } from "../lib/updater";
import { releasePage } from "../lib/missedUpdate";
import { openExternal } from "../lib/open";
import { t, tn } from "../lib/i18n";
import { issueText } from "../lib/doctor";
import { LIMITS } from "../lib/validate";
import { backend } from "../lib/backend";
import type { PreparedImport } from "../lib/importBoard";
import type { SavedView } from "../lib/views";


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
  onMove: (movedId: string, ids: string[]) => void;
  settingsOpen: boolean;
  myWorkOpen: boolean;
  metricsOpen: boolean;
  calendarOpen: boolean;
  /** The « Activité » page (TOD-72). */
  activityOpen: boolean;
  onOpenActivity: () => void;
  /** Cards late or due today. */
  calendarCount: number;
  onOpenCalendar: () => void;
  onOpenMetrics: () => void;
  onOpenSearch: () => void;
  onShowKeys: () => void;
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
  issues: FileIssue[];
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

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = boards.map((b) => b.id);
    const moved = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    onMove(String(active.id), moved);
  };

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
        <span className="brand-name">TODOOM</span>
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
        <button className={`board-link my-work-link ${props.activityOpen ? "active" : ""}`} onClick={props.onOpenActivity} title={t("activity.linkTitle")}>
          <span className="board-name">{t("activity.link")}</span>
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
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={boards.map((b) => b.id)} strategy={verticalListSortingStrategy}>
            {boards.map((b) => (
              <BoardLink
                key={b.id}
                board={b}
                active={b.id === currentId}
                count={counts[b.id] ?? 0}
                onSelect={() => onSelect(b.id)}
              />
            ))}
          </SortableContext>
        </DndContext>
        <input
          className="new-board"
          placeholder={t("sidebar.newBoard")}
          maxLength={LIMITS.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        {name.trim() && (
          <div className="new-board-options">
            <select value={template} onChange={(e) => setTemplate(e.target.value)}>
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
          <div className={`sync sync-${error ? "error" : status}`} title={error ?? undefined}>
            <span className="dot" /> {error ? t("status.readError") : t(`status.${status}`)}
            {error && <p className="sync-why">{error}</p>}
          </div>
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
          {t("update.installing")}{state.progress !== null && ` ${Math.round(state.progress * 100)} %`}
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

/** A board of the list, with the work left on it; dimmed when everything is done (TOD-174). */
function BoardLink({ board, active, count, onSelect }: { board: Board; active: boolean; count: number; onSelect: () => void }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: board.id });

  return (
    <button
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`board-link ${count ? "" : "done"} ${active ? "active" : ""} ${isDragging ? "dragging" : ""}`}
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
