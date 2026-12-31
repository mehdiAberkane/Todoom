import { memo } from "react";
import { CiMark, useCiOf } from "./PrCi";
import { useSortable } from "@dnd-kit/sortable";
import type { Card, Label, MergeRequestState, Priority } from "../types";
import { dueStatus, formatDue } from "../lib/utils";
import { locale, t } from "../lib/i18n";
import { mrLabel, webUrl } from "../lib/dev";
import { translate } from "../lib/dnd";
import { openExternal } from "../lib/open";
import { claimLabel } from "../lib/claim";
import { knownLinks } from "../lib/links";
import { formatDateTime } from "../lib/utils";
import { formatSpent, hoursOf, isRunning, spentMs } from "../lib/timeTracking";
import { useMinuteTick } from "./CardTime";

/** The class and style giving a card its color band (see cardColor), if it has one. */
export function colorOf(color: string | null | undefined): { className: string; style: React.CSSProperties } {
  return color ? { className: "colored", style: { "--card-color": color } as React.CSSProperties } : { className: "", style: {} };
}

const NONE: string[] = [];

// Memoised: a drag or a keystroke redraws only the tiles whose card changed (TOD-158).
export const CardBody = memo(function CardBody({
  card,
  cardRef,
  labels,
  priorities,
  blockers = NONE,
  commentCount = 0,
  attachmentCount = 0,
  checklistDone,
  parts,
}: {
  card: Card;
  /** Short id such as SOL-42. */
  cardRef?: string | null;
  labels: Label[];
  priorities: Priority[];
  /** Titles of the unfinished cards this one depends on. */
  blockers?: string[];
  commentCount?: number;
  attachmentCount?: number;
  /** Items done, counting those turned into finished cards; else the ticked ones. */
  checklistDone?: number;
  /** The cards grouped under this one, finished out of all (TOD-266). */
  parts?: { done: number; total: number };
}) {
  const cardLabels = card.labels.map((id) => labels.find((l) => l.id === id)).filter((l): l is Label => !!l);
  const priority = card.priority ? priorities.find((p) => p.id === card.priority) : undefined;
  const done = checklistDone ?? card.checklist.filter((i) => i.done).length;
  const total = card.checklist.length;
  const links = knownLinks(card).length;
  const due = dueStatus(card.due);

  return (
    <>
      {(cardLabels.length > 0 || priority) && (
        <div className="card-labels">
          {priority && (
            <span
              className="card-priority"
              style={{ "--prio": priority.color } as React.CSSProperties}
              title={t("card.priority", { name: priority.name })}
            >
              {priority.name}
            </span>
          )}
          {cardLabels.map((l) => (
            <span key={l.id} className="card-label" style={{ background: l.color }} title={l.name}>
              {l.name}
            </span>
          ))}
        </div>
      )}
      <div className="card-title">
        {cardRef && <span className="card-ref">{cardRef}</span>}
        {card.title}
      </div>
      {(card.due || total > 0 || card.description || links > 0 || commentCount > 0 || card.branch || card.mergeRequest || card.claimedBy || attachmentCount > 0 || card.repeat || card.estimate || card.time?.length || card.remindAt) && (
        <div className="card-badges">
          {blockers.length > 0 && (
            <span className="badge badge-blocked" title={t("card.blockedTitle", { titles: blockers.join(", ") })}>
              {t("card.blocked")}
            </span>
          )}
          {card.due && (
            <span className={`badge due-${due}`} title={t("card.due")}>
              {due === "overdue" ? "🔥" : "📅"} {formatDue(card.due)}
            </span>
          )}
          {card.time?.length ? (
            <TimeBadge card={card} />
          ) : card.estimate ? (
            <span className="badge" title={t("field.estimate")}>
              ⏱ {t("card.estimate", { n: card.estimate.toLocaleString(locale()) })}
            </span>
          ) : null}
          {card.remindAt && (
            <span className="badge" title={`${t("field.remindAt")} : ${formatDateTime(card.remindAt)}`}>
              ⏰
            </span>
          )}
          {card.repeat && (
            <span className="badge" title={t("repeat.badge", { every: t(`repeat.${card.repeat.every}`) })}>
              🔁
            </span>
          )}
          {parts && (
            <span className={`badge ${parts.total > 0 && parts.done === parts.total ? "badge-done" : ""}`} title={t("parts.tile", parts)}>
              ▣ {parts.done}/{parts.total}
            </span>
          )}
          {total > 0 && (
            <span className={`badge ${done === total ? "badge-done" : ""}`} title={t("card.checklist")}>
              ☑ {done}/{total}
            </span>
          )}
          {card.claimedBy && (
            <span
              className="badge badge-claim"
              title={t("card.claimedTitle", { who: claimLabel(card.claimedBy), date: formatDateTime(card.claimedBy.at) })}
            >
              👤 {[card.claimedBy.host, card.claimedBy.agent].filter(Boolean).join(" · ")}
            </span>
          )}
          {card.mergeRequest ? (
            <MrBadge url={card.mergeRequest.url} state={card.mergeRequest.state} />
          ) : (
            card.branch && (
              <span className="badge" title={t("card.branchTitle", { name: card.branch })}>
                ⑂
              </span>
            )
          )}
          {links > 0 && (
            <span className="badge" title={t("card.linksTitle")}>
              🔗 {links}
            </span>
          )}
          {attachmentCount > 0 && (
            <span className="badge" title={t("card.attachmentsTitle")}>
              📎 {attachmentCount}
            </span>
          )}
          {commentCount > 0 && (
            <span className="badge" title={t("card.commentsTitle")}>
              💬 {commentCount}
            </span>
          )}
          {card.description && (
            <span className="badge" title={t("card.hasDescription")}>
              ≡
            </span>
          )}
        </div>
      )}
    </>
  );
});

/**
 * The card's merge request (pull request on GitHub): a click opens it in the
 * browser, without opening the card or starting a drag.
 */
export function MrBadge({ url, state }: { url: string; state: MergeRequestState }) {
  // Its CI only when it asks for a look: failed, or still running (TOD-330).
  const ci = useCiOf({ mergeRequest: { url, state } });
  const label = (
    <>
      ⑂ {mrLabel(url)} {t(`mr.${state}`)} <CiMark ci={ci} />
    </>
  );
  const className = `badge badge-mr mr-${state}`;
  if (!webUrl(url)) return <span className={className}>{label}</span>;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <button
      type="button"
      className={`${className} badge-link`}
      title={t("card.mrOpen", { label: mrLabel(url), state: t(`mr.${state}`) })}
      onPointerDown={stop}
      onKeyDown={stop}
      onClick={(e) => {
        e.stopPropagation();
        openExternal(url);
      }}
    >
      {label}
    </button>
  );
}

export const CardTile = memo(function CardTile({
  card,
  color,
  cardRef,
  labels,
  priorities,
  blockers,
  commentCount,
  attachmentCount,
  checklistDone,
  parts,
  unsaved,
  selected = false,
  onOpen,
  onSelect,
}: {
  card: Card;
  /** Its band: its own color, else its priority's (cardColor). */
  color?: string | null;
  cardRef?: string | null;
  labels: Label[];
  priorities: Priority[];
  blockers?: string[];
  commentCount?: number;
  attachmentCount?: number;
  checklistDone?: number;
  parts?: { done: number; total: number };
  /** The disk hasn't confirmed the last change of this card yet. */
  unsaved: boolean;
  selected?: boolean;
  onOpen: (id: string) => void;
  /** Ctrl + click (range false) or Shift + click (range true). */
  onSelect?: (id: string, range: boolean) => void;
}) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: `card:${card.id}`,
    attributes: { roleDescription: t("drag.role") },
  });

  return (
    <article
      ref={setNodeRef}
      style={{ ...colorOf(color).style, transform: translate(transform), transition }}
      className={`card ${colorOf(color).className} ${isDragging ? "ghost" : ""} ${unsaved ? "unsaved" : ""} ${selected ? "selected" : ""} ${card.claimedBy ? "claimed" : ""}`}
      aria-selected={selected}
      data-card-id={card.id}
      {...attributes}
      {...listeners}
      onClick={(e) => {
        if (onSelect && (e.ctrlKey || e.metaKey)) onSelect(card.id, false);
        else if (onSelect && e.shiftKey) onSelect(card.id, true);
        else onOpen(card.id);
      }}
      onKeyDown={(e) => {
        // Enter opens the card; the drag sensor keeps Space and the arrows.
        if (e.key === "Enter" && !isDragging) onOpen(card.id);
        else listeners?.onKeyDown?.(e);
      }}
    >
      {unsaved && (
        <div className="unsaved-badge" title={t("card.unsavedTitle")}>
          {t("card.unsaved")}
        </div>
      )}
      <CardBody card={card} cardRef={cardRef} labels={labels} priorities={priorities} blockers={blockers} commentCount={commentCount} attachmentCount={attachmentCount} checklistDone={checklistDone} parts={parts} />
    </article>
  );
});

/** Time spent on a card, next to its estimate (TOD-267); it moves while a timer runs, and turns red past the estimate. */
function TimeBadge({ card }: { card: Card }) {
  const running = isRunning(card);
  const now = useMinuteTick(running);
  const spent = spentMs(card, now);
  const estimate = card.estimate ? card.estimate.toLocaleString(locale()) : null;
  const over = !!card.estimate && hoursOf(spent) > card.estimate;
  const title = [estimate ? t("time.badgeEstimate", { spent: formatSpent(spent), estimate }) : t("time.badge", { spent: formatSpent(spent) }), running ? t("time.badgeRunning") : ""].filter(Boolean).join(" · ");
  return (
    <span className={`badge badge-time ${running ? "time-running" : ""} ${over ? "time-over" : ""}`} title={title}>
      ⏱ {formatSpent(spent)}
      {estimate && ` / ${t("card.estimate", { n: estimate })}`}
    </span>
  );
}
