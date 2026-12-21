import type { Board, Card, MergeRequestState } from "../types";
import { addDays, dueStatus, formatDue, CARD_COLORS, toISODate } from "../lib/utils";
import { t } from "../lib/i18n";
import { prioritiesOf } from "../lib/priority";
import { CharCount } from "./ui";
import { LIMITS, isEstimate, isMoment, MAX_ESTIMATE } from "../lib/validate";
import { branchName, branchUrl, MR_STATES, safeBranch, webUrl } from "../lib/dev";
import { colorName } from "../lib/colorNames";
import { isAsleep, nextDue, REPEATS, type Repeat } from "../lib/recurring";
import { openExternal } from "../lib/open";
import { mayMoveOnMerge, mergeSetting } from "../lib/reviewWatch";
import { useCopy } from "../lib/useCopy";

/** The fields at the side of a card being edited: column, priority, labels, dates, git… */
export function CardFields({
  draft,
  card,
  board,
  set,
  onManageLabels,
  onWake,
}: {
  draft: Card;
  /** The card as it is saved. */
  card: Card;
  board: Board;
  set: (patch: Partial<Card>) => void;
  onManageLabels: () => void;
  /** Brings a routine's next card on the board before its day. */
  onWake: () => void;
}) {
  const mrUrlOk = !draft.mergeRequest?.url.trim() || !!webUrl(draft.mergeRequest.url);
  const branchOk = !draft.branch?.trim() || !!safeBranch(draft.branch);
  // The name a branch for this card gets (board format), offered while the field is empty.
  const suggestedBranch = branchName(draft, board);
  const branchLink = branchUrl(draft.branch, draft.mergeRequest && webUrl(draft.mergeRequest.url) ? draft.mergeRequest : null);
  const toggleLabel = (id: string) =>
    set({ labels: draft.labels.includes(id) ? draft.labels.filter((l) => l !== id) : [...draft.labels, id] });

  const due = dueStatus(draft.due);

  return (
    <>
      <h4>{t("field.columnId")}</h4>
      <select aria-label={t("field.columnId")} value={draft.columnId} onChange={(e) => set({ columnId: e.target.value })}>
        {board.columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>

      <h4>
        {t("field.priority")}
        <button className="link" onClick={onManageLabels}>
          {t("cardModal.manageLabels")}
        </button>
      </h4>
      <div className="label-picker" role="group" aria-label={t("field.priority")}>
        {prioritiesOf(board).map((p) => (
          <button
            key={p.id}
            aria-pressed={draft.priority === p.id}
            className={`filter-chip priority-chip ${draft.priority === p.id ? "on" : ""}`}
            style={{ "--chip": p.color } as React.CSSProperties}
            onClick={() => set({ priority: draft.priority === p.id ? null : p.id })}
          >
            {p.name}
          </button>
        ))}
      </div>

      <h4>
        {t("field.labels")}
        <button className="link" onClick={onManageLabels}>
          {t("cardModal.manageLabels")}
        </button>
      </h4>
      <div className="label-picker" role="group" aria-label={t("field.labels")}>
        {board.labels.map((l) => (
          <button
            key={l.id}
            aria-pressed={draft.labels.includes(l.id)}
            className={`filter-chip ${draft.labels.includes(l.id) ? "on" : ""}`}
            style={{ "--chip": l.color } as React.CSSProperties}
            onClick={() => toggleLabel(l.id)}
          >
            {l.name}
          </button>
        ))}
        {board.labels.length === 0 && <span className="muted">{t("cardModal.noLabels")}</span>}
      </div>

      <h4>{t("field.color")}</h4>
      <div className="card-colors" role="group" aria-label={t("field.color")}>
        <button
          className={`swatch none ${draft.color ? "" : "on"}`}
          onClick={() => set({ color: null })}
          aria-pressed={!draft.color}
          aria-label={t(board.colorByPriority !== false ? "cardModal.priorityColor" : "cardModal.noColor")}
          title={t(board.colorByPriority !== false ? "cardModal.priorityColor" : "cardModal.noColor")}
        />
        {CARD_COLORS.map((c) => (
          <button key={c} className={`swatch ${draft.color === c ? "on" : ""}`} style={{ background: c }} onClick={() => set({ color: c })} aria-pressed={draft.color === c} aria-label={colorName(c)} title={colorName(c)} />
        ))}
      </div>

      <h4>{t("field.due")}</h4>
      <input aria-label={t("field.due")}
        type="date"
        className={due ? `due-${due}` : ""}
        value={draft.due ?? ""}
        onChange={(e) => set({ due: e.target.value || null })}
      />
      <div className="due-shortcuts">
        <button className="btn-ghost small" onClick={() => set({ due: addDays(0) })}>{t("cardModal.today")}</button>
        <button className="btn-ghost small" onClick={() => set({ due: addDays(1) })}>{t("cardModal.tomorrow")}</button>
        <button className="btn-ghost small" onClick={() => set({ due: addDays(7) })}>{t("cardModal.nextWeek")}</button>
        {draft.due && (
          <button className="btn-ghost small" onClick={() => set({ due: null })}>{t("cardModal.remove")}</button>
        )}
      </div>

      <h4>{t("field.start")}</h4>
      <input aria-label={t("field.start")} type="date" value={draft.start ?? ""} max={draft.due ?? undefined} onChange={(e) => set({ start: e.target.value || null })} />

      <h4>{t("field.estimate")}</h4>
      <input aria-label={t("field.estimate")}
        type="number"
        min="0.25"
        max={MAX_ESTIMATE}
        step="0.25"
        placeholder={t("cardModal.hours")}
        value={draft.estimate ?? ""}
        onChange={(e) => {
          const hours = Number(e.target.value);
          set({ estimate: isEstimate(hours) ? hours : null });
        }}
      />

      <h4>{t("field.remindAt")}</h4>
      <input aria-label={t("field.remindAt")} type="datetime-local" value={draft.remindAt ?? ""} onChange={(e) => set({ remindAt: isMoment(e.target.value) ? e.target.value : null })} />
      <div className="due-shortcuts">
        <button className="btn-ghost small" onClick={() => set({ remindAt: `${addDays(1)}T09:00` })}>{t("cardModal.tomorrowNine")}</button>
        {draft.remindAt && (
          <button className="btn-ghost small" onClick={() => set({ remindAt: null })}>{t("cardModal.remove")}</button>
        )}
      </div>

      <h4>{t("field.repeat")}</h4>
      <select aria-label={t("field.repeat")}
        className="repeat-select"
        value={draft.repeat?.every ?? ""}
        onChange={(e) => set({ repeat: e.target.value ? { every: e.target.value as Repeat["every"] } : null })}
      >
        <option value="">{t("repeat.never")}</option>
        {REPEATS.map((r) => (
          <option key={r} value={r}>
            {t(`repeat.${r}`)}
          </option>
        ))}
      </select>
      {draft.repeat && (
        <p className="hint">{t("repeat.hint", { date: formatDue(nextDue(draft.due, draft.repeat, toISODate(new Date()))) })}</p>
      )}
      {isAsleep(card, toISODate(new Date())) && (
        <p className="hint routine-waiting">
          {t("repeat.waiting", { date: formatDue(card.wakeOn!), column: board.columns[0]?.name ?? "" })}{" "}
          <button className="link" onClick={onWake}>
            {t("repeat.wakeNow")}
          </button>
        </p>
      )}

      <h4>{t("field.branch")}</h4>
      <div className="git-row">
        <input aria-label={t("field.branch")}
          className={branchOk ? "" : "invalid"}
          title={branchOk ? undefined : t("git.badBranch")}
          value={draft.branch ?? ""}
          placeholder={suggestedBranch}
          spellCheck={false}
          onChange={(e) => set({ branch: e.target.value || null })}
        />
        {draft.branch?.trim() ? (
          branchOk && <CopyButton value={`git switch -c ${draft.branch.trim()}`} title={t("git.copyCommand")} />
        ) : (
          <button className="icon-btn" onClick={() => set({ branch: suggestedBranch })} title={t("git.useSuggested", { name: suggestedBranch })}>
            ↵
          </button>
        )}
        {branchLink && (
          <button className="icon-btn" onClick={() => openExternal(branchLink)} title={t("git.open")}>
            ↗
          </button>
        )}
      </div>
      {!branchOk && <p className="hint">{t("git.badBranch")}</p>}
      <CharCount value={draft.branch ?? ""} max={LIMITS.branch} />

      <h4>{t("field.mergeRequest")}</h4>
      <div className="git-row">
        <input aria-label={t("field.mergeRequest")}
          className={mrUrlOk ? "" : "invalid"}
          value={draft.mergeRequest?.url ?? ""}
          placeholder={t("git.mrPlaceholder")}
          spellCheck={false}
          title={mrUrlOk ? undefined : t("git.mrInvalid")}
          onChange={(e) =>
            set({ mergeRequest: e.target.value ? { url: e.target.value, state: draft.mergeRequest?.state ?? "open" } : null })
          }
        />
        {draft.mergeRequest && mrUrlOk && (
          <button className="icon-btn" onClick={() => openExternal(draft.mergeRequest!.url)} title={t("git.open")}>
            ↗
          </button>
        )}
      </div>
      <CharCount value={draft.mergeRequest?.url ?? ""} max={LIMITS.url} />
      {draft.mergeRequest && (
        <select aria-label={t("cardModal.mrState")}
          className={`mr-state mr-${draft.mergeRequest.state}`}
          value={draft.mergeRequest.state}
          onChange={(e) => set({ mergeRequest: { ...draft.mergeRequest!, state: e.target.value as MergeRequestState } })}
        >
          {MR_STATES.map((s) => (
            <option key={s} value={s}>
              {t(`mr.${s}`)}
            </option>
          ))}
        </select>
      )}
      <MergedMove card={draft} board={board} onMove={(columnId) => set({ columnId })} />
    </>
  );
}

/** A small button that copies a command, e.g. the one creating the card's branch. */
function CopyButton({ value, title }: { value: string; title: string }) {
  const { copied, copy } = useCopy();
  return (
    <button className="icon-btn" onClick={() => copy(value)} title={`${title}\n${value}`}>
      {copied ? "✓" : "⧉"}
    </button>
  );
}

/** Its PR/MR merged, the card not yet where its board sends merged ones: « Move to A verifier » (TOD-69). */
function MergedMove({ card, board, onMove }: { card: Card; board: Board; onMove: (columnId: string) => void }) {
  const { action, column } = mergeSetting(board);
  if (card.mergeRequest?.state !== "merged" || action === "none" || !mayMoveOnMerge(card, board, column)) return null;
  return (
    <button className="btn-ghost small merged-move" onClick={() => onMove(column.id)} title={t("cardModal.mergedMoveTitle")}>
      {t("prPopup.moveTo", { column: column.name })}
    </button>
  );
}
