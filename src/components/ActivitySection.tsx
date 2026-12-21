import { useMemo, useState } from "react";
import type { CardComment, HistoryEvent } from "../types";
import { authorLabel } from "../lib/activity";
import { formatDateTime, localGet, localSet } from "../lib/utils";
import { t } from "../lib/i18n";
import { CharCount, DangerButton } from "./ui";
import { LIMITS } from "../lib/validate";
import { Markdown } from "./Markdown";
import { mrLabel, MR_STATES } from "../lib/dev";
import type { MergeRequestState } from "../types";

export interface ActivityProps {
  comments: CardComment[];
  /** Oldest first, all writers merged. */
  history: readonly HistoryEvent[];
  onComment: (text: string) => void;
  onDeleteComment: (comment: CardComment) => void;
  canEdit: (comment: CardComment) => boolean;
  onEditComment: (comment: CardComment, text: string) => void;
}

const SHOW_HISTORY_KEY = "todoom-show-history";

type Entry = { at: string; comment: CardComment } | { at: string; event: HistoryEvent };

/**
 * Comments and history of a card, newest first. Comments are written right
 * away, each in its own file, outside the editor's draft.
 */
export function ActivitySection({ comments, history, onComment, onDeleteComment, canEdit, onEditComment }: ActivityProps) {
  const [text, setText] = useState("");
  /** The comment being corrected, and its text so far. */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(() => localGet(SHOW_HISTORY_KEY) !== "0");

  const post = () => {
    const value = text.trim();
    if (!value || value.length > LIMITS.text) return;
    onComment(value);
    setText("");
  };

  const keep = (comment: CardComment) => {
    const value = editing?.text.trim();
    if (value && value.length > LIMITS.text) return;
    if (value && value !== comment.text) onEditComment(comment, value);
    setEditing(null);
  };

  // Not sorted again at each key typed.
  const entries = useMemo<Entry[]>(
    () =>
      [
        ...comments.map((comment) => ({ at: comment.createdAt, comment })),
        ...(showHistory ? history.map((event) => ({ at: event.at, event })) : []),
      ].sort((a, b) => b.at.localeCompare(a.at)),
    [comments, history, showHistory],
  );

  return (
    <>
      <h4>
        {t("field.activity")}
        <label className="history-toggle">
          <input
            type="checkbox"
            checked={showHistory}
            onChange={(e) => {
              setShowHistory(e.target.checked);
              localSet(SHOW_HISTORY_KEY, e.target.checked ? "1" : "0");
            }}
          />
          {t("activity.showHistory")}
        </label>
      </h4>
      <div className="comment-new">
        <textarea aria-label={t("activity.placeholder")}
          rows={2}
          placeholder={t("activity.placeholder")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Ctrl + Enter posts the comment here, instead of saving and closing the card.
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.nativeEvent.stopImmediatePropagation();
              post();
            }
          }}
        />
        <CharCount value={text} max={LIMITS.text} />
        {text.trim() && (
          <button className="btn-primary" onClick={post} disabled={text.trim().length > LIMITS.text} title={t("activity.postTitle")}>
            {t("activity.post")}
          </button>
        )}
      </div>
      <ul className="activity">
        {entries.map((e, i) =>
          "comment" in e ? (
            <li key={e.comment.id} className="comment">
              <div className="comment-head">
                <span className="comment-author">{authorLabel(e.comment.author)}</span>
                <span className="muted">{formatDateTime(e.comment.createdAt)}</span>
                {e.comment.editedAt && <span className="muted">· {t("activity.edited", { date: formatDateTime(e.comment.editedAt) })}</span>}
                {canEdit(e.comment) && editing?.id !== e.comment.id && (
                  <button className="icon-btn" onClick={() => setEditing({ id: e.comment.id, text: e.comment.text })} title={t("activity.edit")}>
                    ✎
                  </button>
                )}
                <DangerButton className="icon-btn" onConfirm={() => onDeleteComment(e.comment)} confirmLabel={t("common.sureQ")} title={t("activity.delete")}>
                  🗑
                </DangerButton>
              </div>
              {editing?.id === e.comment.id ? (
                <div className="comment-new">
                  <textarea aria-label={t("activity.placeholder")}
                    rows={3}
                    autoFocus
                    value={editing.text}
                    onChange={(ev) => setEditing({ id: e.comment.id, text: ev.target.value })}
                    onKeyDown={(ev) => {
                      // Both stay here: neither saves nor closes the card.
                      const save = ev.key === "Enter" && (ev.ctrlKey || ev.metaKey);
                      if (!save && ev.key !== "Escape") return;
                      ev.preventDefault();
                      ev.nativeEvent.stopImmediatePropagation();
                      if (save) keep(e.comment);
                      else setEditing(null);
                    }}
                  />
                  <CharCount value={editing.text} max={LIMITS.text} />
                  <button className="btn-primary" onClick={() => keep(e.comment)} disabled={!editing.text.trim() || editing.text.trim().length > LIMITS.text}>
                    {t("activity.editSave")}
                  </button>
                  <button className="btn-ghost" onClick={() => setEditing(null)}>
                    {t("activity.editCancel")}
                  </button>
                </div>
              ) : (
                <div className="comment-text">
                  <Markdown text={e.comment.text} />
                </div>
              )}
            </li>
          ) : (
            <li key={`${e.event.at}-${e.event.field}-${e.event.by.host}-${i}`} className="event">
              <span className="muted">
                {formatDateTime(e.event.at)} · {authorLabel(e.event.by)}
              </span>{" "}
              {describeEvent(e.event)}
            </li>
          ),
        )}
        {entries.length === 0 && <li className="muted">{t("activity.empty")}</li>}
      </ul>
    </>
  );
}

/** "open https://…/-/merge_requests/12" → "!12 ouverte". */
function mrText(value: string | null | undefined): string {
  if (!value) return t("describe.none");
  const [state, url = ""] = value.split(" ");
  const known = MR_STATES.includes(state as MergeRequestState);
  return `${mrLabel(url)} ${known ? t(`mr.${state as MergeRequestState}`) : state}`;
}

/** A change in words: « Colonne : En cours → A verifier »… */
export function describeEvent(e: HistoryEvent): string {
  const v = (x: string | null | undefined) => x || t("describe.none");
  switch (e.field) {
    case "created":
      return t("history.created", { to: v(e.to) });
    case "archived":
      return e.to ? t("history.archived") : t("history.restored");
    case "description":
      return t("history.description");
    case "column":
    case "title":
    case "priority":
    case "labels":
    case "due":
    case "branch":
      return t(`history.${e.field}`, { from: v(e.from), to: v(e.to) });
    case "mergeRequest":
      return t("history.mergeRequest", { from: mrText(e.from), to: mrText(e.to) });
    case "board":
      return t("history.board", { from: v(e.from), to: v(e.to) });
    case "claimedBy":
      return e.to ? t("history.claimed", { to: e.to }) : t("history.released", { from: v(e.from) });
    default:
      return String(e.field);
  }
}
