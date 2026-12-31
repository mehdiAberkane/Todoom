import { useState } from "react";
import type { Attachment, Board, Card, CardComment, CustomTemplate, HistoryEvent } from "../types";
import type { Actions } from "../lib/store";
import type { Located } from "../lib/links";
import { mergedHistory } from "../lib/activity";
import { nextNumber, refOf } from "../lib/shortid";
import { accepted, awaitsVerdict, sentBack } from "../lib/verdict";
import { t } from "../lib/i18n";
import { CardModal } from "./CardModal";
import { ErrorBoundary } from "./ErrorBoundary";
import type { QueueProps } from "./QueueNav";
import { LabelManager } from "./LabelManager";

/**
 * The window of a card already on a board, with all it can do: over its board, or over
 * the page it was opened from (« My work », the calendar…: TOD-322).
 */
export function CardWindow({ card, board, boardCards, boards, actions, index, comments, history, attachments, templates, onSaveTemplates, notice, onClose, onOpenCard, onFilterParts, onSeeOnBoard, queue, onJudged }: {
  card: Card;
  board: Board;
  /** Every card of its board, archived ones included: numbers count them. */
  boardCards: Card[];
  /** Every board, to move the card to another one. */
  boards: Board[];
  actions: Actions;
  index: Map<string, Located>;
  comments: Record<string, CardComment[]>;
  history: Record<string, Record<string, HistoryEvent[]>>;
  attachments: Record<string, Attachment[]>;
  templates: CustomTemplate[];
  onSaveTemplates: (templates: CustomTemplate[]) => void;
  notice?: string | null;
  onClose: () => void;
  /** A linked card, the copy just made, or this card once on its new board. */
  onOpenCard: (boardId: string, cardId: string) => void;
  onFilterParts: () => void;
  /** Leaves the page for the card's board; left out when that board is already behind. */
  onSeeOnBoard?: () => void;
  /** Opened from the cards to review (TOD-324). */
  queue?: QueueProps;
  /** Once a verdict is given, in place of closing. */
  onJudged?: () => void;
}) {
  const [showLabels, setShowLabels] = useState(false);
  // In one action with its comment: a single Ctrl + Z takes both back.
  const judge = (judged: Card | null, comment?: string) => {
    if (!judged) return;
    actions.saveCard(judged);
    if (comment) actions.addComment(judged, comment, true);
    (onJudged ?? onClose)();
  };
  const verdict = awaitsVerdict(card, board)
    ? {
        onAccept: accepted(card, board, boardCards) ? (now: Card) => judge(accepted(now, board, boardCards)) : undefined,
        onRedo: sentBack(card, board, boardCards) ? (now: Card, reason: string) => judge(sentBack(now, board, boardCards), t("verdict.comment", { reason })) : undefined,
      }
    : undefined;
  return (
    <>
      <ErrorBoundary file={`boards/${card.boardId}/cards/${card.id}.json`}>
        <CardModal
          templates={templates}
          onSaveTemplates={onSaveTemplates}
          card={card}
          board={board}
          cardRef={refOf(board, card)}
          onSave={actions.saveCard}
          onClose={onClose}
          notice={notice}
          onManageLabels={() => setShowLabels(true)}
          onSeeOnBoard={onSeeOnBoard}
          links={{
            index,
            onLink: (type, target) => actions.linkCards(card, type, target),
            onUnlink: (targetId) => actions.unlinkCards(card, index.get(targetId)?.card, targetId),
            onOpen: onOpenCard,
            onFilterParts,
          }}
          transfer={{
            boards,
            onDuplicate: (current) => {
              const copy = actions.duplicateCard(current);
              setTimeout(() => onOpenCard(copy.boardId, copy.id), 0);
            },
            onMoveToBoard: async (edits, boardId, columnId) => {
              const target = boards.find((b) => b.id === boardId);
              if (!target) return;
              const moved = await actions.moveCardToBoard(card, edits, target, columnId);
              onOpenCard(target.id, moved.id);
            },
          }}
          onItemToCard={(text) => {
            // A new card at the bottom of the first column, that this one depends on.
            const columnId = board.columns[0]?.id ?? card.columnId;
            const order = boardCards.filter((c) => c.columnId === columnId && !c.archivedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1;
            const made = actions.newCard(board, columnId, text, order, nextNumber(boardCards, board.archivedNumber));
            actions.linkCards(card, "dependsOn", made);
            return made;
          }}
          attachments={{
            attachments: attachments[card.id] ?? [],
            boardId: board.id,
            onAdd: (file) => actions.addAttachment(card, file),
            onRemove: (a) => actions.removeAttachment(a, board.id),
          }}
          activity={{
            comments: comments[card.id] ?? [],
            history: mergedHistory(history[card.id]),
            onComment: (text) => actions.addComment(card, text),
            onDeleteComment: (c) => actions.deleteComment(c, board.id),
            canEdit: actions.ownComment,
            onEditComment: (c, text) => actions.editComment(c, board.id, text),
          }}
          claim={{ onTake: () => actions.claimCard(card), onRelease: () => actions.releaseCard(card) }}
          time={{
            host: actions.claimHere().host,
            onStart: () => actions.startTimer(card),
            onStop: () => actions.stopTimer(card),
            onAdd: (minutes) => actions.addTime(card, minutes),
            onRemove: (id) => actions.removeTime(card, id),
          }}
          verdict={verdict}
          queue={queue}
          onRestore={card.archivedAt ? () => actions.restoreCard(board, card, boardCards) : undefined}
        />
      </ErrorBoundary>
      {showLabels && <LabelManager board={board} onSave={actions.saveBoard} onClose={() => setShowLabels(false)} />}
    </>
  );
}
