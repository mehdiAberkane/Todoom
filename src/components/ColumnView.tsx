import { memo, useMemo, useState } from "react";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import type { Card, Column, Label, Priority } from "../types";
import { CardTile } from "./CardTile";
import { DangerButton, InlineEdit } from "./ui";
import { translate } from "../lib/dnd";
import { emptyColumnLine } from "../lib/utils";
import { refOf } from "../lib/shortid";
import { COLUMN_SORTS, columnSort, type ColumnSort } from "../lib/sorting";
import { CLOSED_PAGE, shownCards } from "../lib/shownCards";
import { COLUMN_ROLES, columnRole, roleOfName } from "../lib/links";
import { locale, t, tn } from "../lib/i18n";

/** What a column can be asked, the same object for all of them and at every render. */
export interface ColumnActions {
  add: (columnId: string, title: string) => void;
  update: (columnId: string, patch: Partial<Column>) => void;
  sort: (column: Column, sort: ColumnSort) => void;
  remove: (columnId: string) => void;
  /** Adds its cards shown now to the selection (TOD-325). */
  select: (columnId: string) => void;
}

interface Props {
  column: Column;
  cards: Card[];
  labels: Label[];
  priorities: Priority[];
  /** Titles of the unfinished cards each card waits for, by card id. */
  blockers: Map<string, string[]>;
  checklistDone: Map<string, number>;
  /** The progress of the cards that group others (TOD-266), by card id. */
  parts: Map<string, { done: number; total: number }>;
  boardKey?: string;
  comments: Record<string, unknown[]>;
  attachments: Record<string, unknown[]>;
  unsavedIds: ReadonlySet<string>;
  onOpen: (id: string) => void;
  selectedIds: ReadonlySet<string>;
  onSelect: (id: string, range: boolean) => void;
  actions: ColumnActions;
  /** The color of a card's band: its own, else its priority's. */
  colorFor: (card: Card) => string | null;
  /** Cards in the column, filters aside: what the limit counts. */
  total: number;
  /** Cards of the column the filters leave out (TOD-301). */
  hidden: number;
  /** The card being dragged, if any: always drawn. */
  dragged?: string;
}

/**
 * Is there nothing new to draw? The maps are those of the whole board, made anew at each
 * card saved: only what they say of this column's cards counts (TOD-252).
 */
export function sameColumn(a: Props, b: Props): boolean {
  const { blockers, checklistDone, parts, comments, attachments, unsavedIds, selectedIds } = a;
  const progress = (p?: { done: number; total: number }) => (p ? `${p.done}/${p.total}` : "");
  const byCard: string[] = ["blockers", "checklistDone", "parts", "comments", "attachments", "unsavedIds", "selectedIds"] satisfies (keyof Props)[];
  // Both sides' keys: `dragged` is only there while a card is dragged.
  if (Object.keys({ ...a, ...b }).some((k) => !byCard.includes(k) && a[k as keyof Props] !== b[k as keyof Props])) return false;
  return b.cards.every(
    ({ id }) =>
      blockers.get(id)?.join("\n") === b.blockers.get(id)?.join("\n") &&
      checklistDone.get(id) === b.checklistDone.get(id) &&
      progress(parts.get(id)) === progress(b.parts.get(id)) &&
      (comments[id]?.length ?? 0) === (b.comments[id]?.length ?? 0) &&
      (attachments[id]?.length ?? 0) === (b.attachments[id]?.length ?? 0) &&
      unsavedIds.has(id) === b.unsavedIds.has(id) &&
      selectedIds.has(id) === b.selectedIds.has(id),
  );
}

export const ColumnView = memo(function ColumnView({ column, cards, labels, priorities, blockers, checklistDone, parts, boardKey, comments, attachments, unsavedIds, onOpen, selectedIds, onSelect, actions, colorFor, total, hidden, dragged }: Props) {
  const onUpdate = (patch: Partial<Column>) => actions.update(column.id, patch);
  const onSort = (sort: ColumnSort) => actions.sort(column, sort);
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: `col:${column.id}`,
    attributes: { roleDescription: t("drag.role") },
  });

  // A finished column only grows: its first cards are drawn, the others on demand (TOD-250).
  const [limit, setLimit] = useState(CLOSED_PAGE);
  const shown = useMemo(() => shownCards(column, cards, limit, dragged), [column, cards, limit, dragged]);
  const left = Math.max(0, cards.length - shown.length);
  // A new list at each render would redraw every tile through dnd-kit's context.
  const ids = useMemo(() => shown.map((c) => `card:${c.id}`), [shown]);

  const over = column.limit !== undefined && total > column.limit;
  // While a filter hides some of its cards, the column says how many it shows, of how many.
  const partly = hidden > 0 && (
    <span className="filter-count" title={tn("column.hidden", hidden)}>
      {cards.length} / {cards.length + hidden}
    </span>
  );
  const hours = cards.reduce((sum, c) => sum + (c.estimate ?? 0), 0);

  // Collapsed: a narrow strip, still a place to drop cards; a click opens it again.
  if (column.collapsed) {
    return (
      <section
        ref={setNodeRef}
        style={{ transform: translate(transform), transition }}
        className={`column collapsed ${isDragging ? "ghost" : ""} ${over ? "over-limit" : ""}`}
        {...attributes}
        {...listeners}
        title={t("column.expand", { name: column.name })}
      >
        {partly || <span className="count">{total}</span>}
        <button
          className="collapsed-name row-open"
          onClick={() => onUpdate({ collapsed: false })}
          // Enter opens the column; on the strip itself it starts a drag.
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation()}
          aria-expanded={false}
          aria-label={t("column.expand", { name: column.name })}
        >
          {column.name}
        </button>
      </section>
    );
  }

  return (
    <section
      ref={setNodeRef}
      style={{ transform: translate(transform), transition }}
      className={`column ${isDragging ? "ghost" : ""} ${over ? "over-limit" : ""}`}
    >
      <header className="column-head" {...attributes} {...listeners}>
        <InlineEdit value={column.name} onSave={(name) => onUpdate({ name })} className="column-title" label={t("ui.columnName")} />
        {partly}
        {(column.limit !== undefined || !partly) && (
          <span className="count" title={over ? t("column.overLimit", { n: total, limit: column.limit! }) : undefined}>
            {column.limit !== undefined ? `${total}/${column.limit}` : cards.length}
          </span>
        )}
        {hours > 0 && (
          <span className="column-estimate" title={t("column.estimate", { n: hours.toLocaleString(locale()) })}>
            ⏱ {t("card.estimate", { n: hours.toLocaleString(locale()) })}
          </span>
        )}
        <ColumnSortBadge column={column} onSort={onSort} />
        {column.archiveAfter && (
          <span className="auto-archive" title={tn("column.autoArchiveTitle", column.archiveAfter)}>
            🗄 {t("dur.d", { d: column.archiveAfter })}
          </span>
        )}
        <ColumnMenu column={column} onSort={onSort} onUpdate={onUpdate} onSelectAll={cards.length ? () => actions.select(column.id) : undefined} />
        <DangerButton
          className="icon-btn"
          onConfirm={() => actions.remove(column.id)}
          confirmLabel={t("column.deleteQ")}
          title={t("column.deleteTitle")}
        >
          🗑
        </DangerButton>
      </header>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div className="card-list">
          {shown.map((c) => (
            <CardTile
              key={c.id}
              card={c}
              color={colorFor(c)}
              cardRef={refOf({ key: boardKey }, c)}
              labels={labels}
              priorities={priorities}
              blockers={blockers.get(c.id)}
              commentCount={comments[c.id]?.length ?? 0}
              attachmentCount={attachments[c.id]?.length ?? 0}
              checklistDone={checklistDone.get(c.id)}
              parts={parts.get(c.id)}
              unsaved={unsavedIds.has(c.id)}
              selected={selectedIds.has(c.id)}
              onOpen={onOpen}
              onSelect={onSelect}
            />
          ))}
          {left > 0 && (
            <button className="show-more" onClick={() => setLimit((n) => n + CLOSED_PAGE)}>
              {t("column.showMore", { n: Math.min(left, CLOSED_PAGE), left })}
            </button>
          )}
          {cards.length === 0 && <div className="empty-col">{hidden ? tn("column.hidden", hidden) : emptyColumnLine(column.id)}</div>}
        </div>
      </SortableContext>
      <QuickAdd onAdd={(title) => actions.add(column.id, title)} />
    </section>
  );
}, sameColumn)

export function ColumnPreview({ column, count }: { column: Column; count: number }) {
  return (
    <section className="column overlay">
      <header className="column-head">
        <span className="column-title">{column.name}</span>
        <span className="count">{count}</span>
      </header>
    </section>
  );
}

function QuickAdd({ onAdd }: { onAdd: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  if (!open) {
    return (
      <button className="add-card" onClick={() => setOpen(true)}>
        {t("column.addCard")}
      </button>
    );
  }

  const submit = () => {
    const title = text.trim();
    if (title) onAdd(title);
    setText("");
  };

  return (
    <div className="quick-add">
      <textarea aria-label={t("column.cardTitlePlaceholder")}
        autoFocus
        rows={2}
        placeholder={t("column.cardTitlePlaceholder")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") setOpen(false);
        }}
        onBlur={() => !text.trim() && setOpen(false)}
      />
      <div className="quick-add-actions">
        <button className="btn-primary" onMouseDown={(e) => e.preventDefault()} onClick={submit}>
          {t("common.add")}
        </button>
        <button className="btn-ghost" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/** The column's sort in its header (↓ Priorité); a click opens the choices. */
function ColumnSortBadge({ column, onSort }: { column: Column; onSort: (sort: ColumnSort) => void }) {
  const [open, setOpen] = useState(false);
  const current = columnSort(column);
  return (
    <span className="sort-menu column-sort" onPointerDown={(e) => e.stopPropagation()} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="sort-badge" onClick={() => setOpen((o) => !o)} title={t(column.sort ? "column.sortTitleChosen" : "column.sortTitleDefault")} aria-expanded={open}>
        {current === "manual" ? "↕" : "↓"} {t(`sort.short.${current}`)}
      </button>
      {open && (
        <div className="sort-options" role="menu">
          <SortChoices current={current} onSort={(sort) => (onSort(sort), setOpen(false))} />
        </div>
      )}
    </span>
  );
}

/** The sorts a column can have, the current one ticked. */
function SortChoices({ current, onSort }: { current: ColumnSort; onSort: (sort: ColumnSort) => void }) {
  return (
    <>
      <div className="menu-title">{t("column.sortTitle")}</div>
      {COLUMN_SORTS.map((sort) => (
        <button key={sort} role="menuitemradio" aria-checked={sort === current} onClick={() => onSort(sort)}>
          {sort === current ? "✓ " : ""}
          {t(`sort.${sort}`)}
        </button>
      ))}
    </>
  );
}

/** ⋯ on a column: its sort, collapse it, its role, set its card limit and its automatic archiving. */
function ColumnMenu({
  column,
  onSort,
  onUpdate,
  onSelectAll,
}: {
  column: Column;
  onSort: (sort: ColumnSort) => void;
  onUpdate: (patch: Partial<Column>) => void;
  onSelectAll?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(column.limit !== undefined ? String(column.limit) : "");
  const [archiveAfter, setArchiveAfter] = useState(column.archiveAfter !== undefined ? String(column.archiveAfter) : "");
  // A whole number above 0, or nothing (no limit, never archived).
  const positive = (text: string) => {
    const n = Math.floor(Number(text));
    return text.trim() && n > 0 ? n : undefined;
  };
  const saveLimit = () => {
    const nextLimit = positive(limit);
    const nextArchive = positive(archiveAfter);
    const patch: Partial<Column> = {};
    if (nextLimit !== column.limit) patch.limit = nextLimit;
    if (nextArchive !== column.archiveAfter) patch.archiveAfter = nextArchive;
    if (Object.keys(patch).length) onUpdate(patch);
    setLimit(nextLimit !== undefined ? String(nextLimit) : "");
    setArchiveAfter(nextArchive !== undefined ? String(nextArchive) : "");
  };
  return (
    <span className="sort-menu" onPointerDown={(e) => e.stopPropagation()} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && (saveLimit(), setOpen(false))}>
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} title={t("column.menu")} aria-expanded={open}>
        ⋯
      </button>
      {open && (
        <div className="sort-options" role="menu">
          <SortChoices
            current={columnSort(column)}
            onSort={(sort) => {
              onSort(sort);
              setOpen(false);
            }}
          />
          {onSelectAll && (
            <button
              role="menuitem"
              onClick={() => {
                onSelectAll();
                setOpen(false);
              }}
            >
              {t("column.selectAll")}
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => {
              onUpdate({ collapsed: true });
              setOpen(false);
            }}
          >
            {t("column.collapse")}
          </button>
          <label className="menu-limit" title={t("column.roleTitle")}>
            {t("column.role")}
            <select
              value={column.role && column.role === columnRole(column) ? column.role : ""}
              onChange={(e) => onUpdate({ role: e.target.value || undefined })}
            >
              <option value="">{t("column.roleAuto", { role: t(`column.role.${roleOfName(column.name)}`) })}</option>
              {COLUMN_ROLES.map((role) => (
                <option key={role} value={role}>
                  {t(`column.role.${role}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="menu-limit">
            {t("column.limit")}
            <input
              type="number"
              min={1}
              value={limit}
              placeholder={t("column.limitPlaceholder")}
              onChange={(e) => setLimit(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (saveLimit(), setOpen(false))}
            />
          </label>
          <label className="menu-limit" title={t("column.archiveAfterTitle")}>
            {t("column.archiveAfter")}
            <input
              type="number"
              min={1}
              value={archiveAfter}
              placeholder={t("column.archiveAfterPlaceholder")}
              onChange={(e) => setArchiveAfter(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (saveLimit(), setOpen(false))}
            />
          </label>
        </div>
      )}
    </span>
  );
}
