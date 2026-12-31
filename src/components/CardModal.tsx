import { useEffect, useMemo, useRef, useState } from "react";
import type { Board, Card, Claim, CustomTemplate } from "../types";
import { formatDateTime, now } from "../lib/utils";
import { conflicts, editsOf, mergeEdits, rebase, type Field } from "../lib/merge";
import { t } from "../lib/i18n";
import { CharCount, LimitBanner, Modal } from "./ui";
import { issueText } from "../lib/doctor";
import { cardProblem, LIMITS } from "../lib/validate";
import { LinkSection, Mentions, type LinkProps } from "./LinkSection";
import { CardTime, type TimeProps } from "./CardTime";
import { ActivitySection, type ActivityProps } from "./ActivitySection";
import { MarkdownView } from "./Markdown";
import { toggleTask } from "../lib/markdown";
import { applyTemplate, CARD_TEMPLATES, checkTemplates, putTemplate, templateOf } from "../lib/templates";
import { SaveAsTemplate } from "./CardTemplatesSection";
import { AttachmentsSection, filesOf, type AttachmentProps } from "./AttachmentsSection";
import { safeBranch, webUrl } from "../lib/dev";
import { withLink, withoutLink, type Located } from "../lib/links";
import { isEmptyNew, onBoard, type NewCardExtras } from "../lib/newCard";
import { MAX_ATTACHMENT_BYTES } from "../lib/attachments";
import { CardConflict, fieldLabel } from "./CardConflict";
import { CardChecklist } from "./CardChecklist";
import { CardFields } from "./CardFields";
import { CardClaim, CardTransfer, NewFiles, CopyRef, Tracking } from "./CardParts";
import { AgentApproval } from "./AgentApproval";
import { QueueNav, type QueueProps } from "./QueueNav";
import { ReviewHead } from "./ReviewHead";
import { VerdictButtons, type VerdictProps } from "./VerdictButtons";

interface Props {
  card: Card;
  board: Board;
  onSave: (card: Card) => void;
  onClose: () => void;
  onManageLabels: () => void;
  /** Opened over a page (TOD-322): leaves it for the card's board, with what was edited here saved. */
  onSeeOnBoard?: () => void;
  /** A card not on the board yet: closing without typing anything creates nothing. */
  isNew?: boolean;
  /** Links to other cards; left out for a card not saved yet. */
  links?: LinkProps;
  /** Short id such as SOL-42. */
  cardRef?: string | null;
  /** Comments and history; left out for a card not saved yet. */
  activity?: ActivityProps;
  /** Take or release the card; left out for a card not saved yet. Written right away, like links. */
  claim?: { onTake: () => void; onRelease: () => void };
  /** Time worked on the card (TOD-267); left out for a card not saved yet. Written right away, like the claim. */
  time?: TimeProps;
  /** For a card to review: done, or to do again (TOD-323). Each gets the card with the edits made here. */
  verdict?: VerdictProps;
  /** Opened from the cards to review: goes to the next one, what was edited here saved (TOD-324). */
  queue?: QueueProps;
  /** For an archived card: puts it back on the board. */
  onRestore?: () => void;
  /** Files attached to the card; left out for a card not saved yet. */
  attachments?: AttachmentProps;
  /** Makes a card of a checklist item's text, which this card then depends on. */
  onItemToCard?: (text: string) => Card;
  /** Copy and move; left out for a card not saved yet. They get the card with the edits made here. */
  transfer?: {
    boards: Board[];
    onDuplicate: (current: Card) => void;
    /** `edits`: what was changed in the window and not saved yet, to move along (TOD-179). */
    onMoveToBoard: (edits: Partial<Card>, boardId: string, columnId: string) => Promise<void>;
  };
  /**
   * A new card (with `isNew`): links, claim, files and a first comment are kept here
   * and written with the card when it is saved; closed empty, nothing is written (TOD-105).
   */
  create?: {
    index: Map<string, Located>;
    /** The boards it can be created on; picking one shows that board's columns and labels. */
    boards: Board[];
    onPickBoard: (boardId: string) => void;
    /** The number the card would get on the board shown. */
    number: number;
    onOpen: (boardId: string, cardId: string) => void;
    /** This computer's claim, for « Take ». */
    claim: () => Claim;
    /** Makes a card of a checklist item's text, right away; the new card will depend on it. */
    onItemToCard: (text: string) => Card;
    onCreate: (card: Card, extras: NewCardExtras) => void;
  };
  /** A message shown on opening, such as a file that couldn't be attached when the card was created. */
  notice?: string | null;
  /** The user's card templates (TOD-192). */
  templates: CustomTemplate[];
  onSaveTemplates: (templates: CustomTemplate[]) => void;
}

/**
 * Edits a draft and saves once on close, so typing doesn't rewrite the file on
 * every keystroke. `card` follows reloads while the window is open: only the
 * fields edited here are written over it, so changes made elsewhere (another
 * PC, the agent) are kept.
 */
export function CardModal({ card, board, onSave, onClose, onManageLabels, onSeeOnBoard, isNew = false, links, cardRef, activity, claim, time, verdict, queue, onRestore, attachments, onItemToCard, transfer, create, notice, templates, onSaveTemplates }: Props) {
  // The version the edits started from, moved forward as outside changes come in.
  const [base, setBase] = useState(card);
  const [draft, setDraft] = useState(card);
  // The description is read as Markdown; it is edited as text when empty, or on demand.
  const [editingDesc, setEditingDesc] = useState(() => !card.description.trim());
  // The card as it would be saved now: what a copy or a move takes.
  const current = () => mergeEdits(base, cleaned(), card) ?? card;
  const otherBoards = transfer?.boards.filter((b) => b.id !== board.id && !b.archivedAt) ?? [];

  // Files pasted, dropped or picked are attached right away, like comments; to a new
  // card, once it is saved (kept here until then).
  const [attachError, setAttachError] = useState<string | null>(notice ?? null);
  const [dropping, setDropping] = useState(false);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [newComment, setNewComment] = useState("");
  const canAttach = !!attachments || !!create;
  const attach = (files: File[]) => {
    setAttachError(null);
    if (create) {
      const big = files.find((f) => f.size > MAX_ATTACHMENT_BYTES);
      if (big) setAttachError(t("attach.tooBig", { name: big.name }));
      setNewFiles((list) => [...list, ...files.filter((f) => f.size <= MAX_ATTACHMENT_BYTES)]);
      return;
    }
    if (!attachments) return;
    for (const file of files) attachments.onAdd(file).catch((e) => setAttachError(e instanceof Error ? e.message : String(e)));
  };
  const [incoming, setIncoming] = useState<Field[]>([]);
  const [resolving, setResolving] = useState<{ fields: Field[]; archive: boolean } | null>(null);
  const set = (patch: Partial<Card>) => setDraft((d) => ({ ...d, ...patch }));

  useEffect(() => {
    const r = rebase(base, draft, card);
    if (!r.incoming.length) return;
    setBase(r.base);
    setDraft(r.draft);
    setIncoming((prev) => [...new Set([...prev, ...r.incoming])]);
  }, [card]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new card moved to another board: its column, labels and priority follow that board.
  useEffect(() => {
    if (!create || draft.boardId === board.id) return;
    setBase((b) => onBoard(b, board, create.number));
    setDraft((d) => onBoard(d, board, create.number));
  }, [board]); // eslint-disable-line react-hooks/exhaustive-deps
  // Its links are checked (no cycle) and shown as if it were already on the board.
  const createIndex = create?.index;
  const newIndex = useMemo(
    () => (createIndex ? new Map(createIndex).set(draft.id, { card: draft, board }) : null),
    [createIndex, draft, board],
  );

  // A merge request whose address isn't a web address, or a branch name no command line should get, is dropped rather than saved.
  const cleaned = () => ({
    ...draft,
    title: draft.title.trim() || base.title || t("cardModal.untitled"),
    branch: safeBranch(draft.branch),
    mergeRequest: draft.mergeRequest && webUrl(draft.mergeRequest.url) ? { ...draft.mergeRequest, url: webUrl(draft.mergeRequest.url)! } : null,
  });
  const pending = conflicts(base, cleaned(), card);
  // What the app couldn't read back isn't written: the window stays open with it (TOD-181).
  const unfit = cardProblem(cleaned()) ?? (newComment.length > LIMITS.text ? { code: "too_long" as const, field: "activity", max: LIMITS.text } : null);
  const unfitText = unfit && (unfit.code === "too_long" ? t("limit.over", { field: t(`field.${unfit.field}` as "field.title"), max: unfit.max! }) : issueText(unfit));

  const finish = (archive: boolean, theirs: ReadonlySet<Field>) => {
    if (create) {
      // Written with everything gathered here, or not at all when nothing was put in it.
      const extras = { files: newFiles, comment: newComment };
      if (!isEmptyNew(base, draft, extras)) create.onCreate(cleaned(), extras);
      onClose();
      return;
    }
    // A new card only exists once something was put in it; picking a column alone isn't enough.
    const empty = isNew && !mergeEdits(base, { ...draft, columnId: base.columnId }, card, theirs);
    const merged = empty ? null : mergeEdits(base, cleaned(), card, theirs);
    if (archive) onSave({ ...(merged ?? card), archivedAt: now() });
    else if (merged) onSave(merged);
    onClose();
  };

  // Asks which version to keep when a field was also changed elsewhere.
  const leave = (archive: boolean) => {
    if (unfit) return document.querySelector(".limit-banner")?.scrollIntoView({ block: "nearest" });
    if (pending.length) {
      setResolving({ fields: pending, archive });
    } else {
      finish(archive, new Set());
    }
  };
  const close = () => leave(false);
  // Saves this card on the way to the linked one, or to its board; if a field needs a choice, stays here.
  const leaveFor = (go: () => void) => {
    if (pending.length || unfit) return close();
    finish(false, new Set());
    go();
  };
  // The verdict takes along what was edited here; a field to choose or to shorten comes first.
  const judge = (give: (card: Card) => void) => {
    if (pending.length || unfit) return close();
    give(current());
  };
  const openLinked = (boardId: string, cardId: string) => leaveFor(() => (links ?? create)?.onOpen(boardId, cardId));
  // A checklist item made a card: this card depends on it (written now, or with the new card).
  const itemToCard = links || create ? (onItemToCard ?? create?.onItemToCard) : undefined;
  const makeItemCard = (id: string, text: string) => {
    if (!itemToCard) return;
    const made = itemToCard(text);
    setDraft((d) => {
      const checklist = d.checklist.map((i) => (i.id === id ? { ...i, cardId: made.id } : i));
      return create ? { ...withLink(d, "dependsOn", made.id), checklist } : { ...d, checklist };
    });
  };
  // Ctrl + Enter (Cmd + Enter on a Mac) saves from any field, like the button.
  const closeRef = useRef<(() => void) | null>(close);
  closeRef.current = resolving ? null : close; // not while choosing between versions
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || !closeRef.current) return;
      // Another window open over this card keeps the keys (TOD-159).
      const windows = document.querySelectorAll(".modal");
      if (!windows[windows.length - 1]?.contains(head.current)) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Keeps any pending edits; archiving is reversible, so no confirmation.
  const archive = () => leave(true);



  if (resolving) {
    return (
      <CardConflict
        fields={resolving.fields}
        archive={resolving.archive}
        mine={cleaned()}
        theirs={card}
        board={board}
        onBack={() => setResolving(null)}
        onKeep={(theirs) => finish(resolving.archive, theirs)}
      />
    );
  }

  return (
    <Modal onClose={close} className={`card-modal ${dropping ? "dropping" : ""}`}>
      <div
        className="drop-area"
        onPaste={(e) => {
          const files = filesOf(e.clipboardData);
          if (!canAttach || !files.length) return;
          e.preventDefault();
          attach(files);
        }}
        onDragOver={(e) => {
          if (!canAttach || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
        onDrop={(e) => {
          if (!canAttach) return;
          e.preventDefault();
          setDropping(false);
          attach(filesOf(e.dataTransfer));
        }}
      >
      <div className="modal-head" ref={head}>
        {cardRef && <CopyRef value={cardRef} />}
        <textarea aria-label={t("field.title")}
          className="modal-title"
          rows={1}
          value={draft.title}
          onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })}
          placeholder={t("cardModal.title")}
          autoFocus={isNew}
        />
        <CharCount value={draft.title} max={LIMITS.title} />
        {queue && <QueueNav {...queue} onNext={queue.onNext && (() => leaveFor(queue.onNext!))} onPrevious={queue.onPrevious && (() => leaveFor(queue.onPrevious!))} />}
        <button className="icon-btn" onClick={close} title={t("common.closeEsc")}>
          ✕
        </button>
      </div>

      {card.archivedAt && (
        <div className="archived-banner">
          {t("cardModal.archivedBanner", { date: formatDateTime(card.archivedAt) })}
          {onRestore && (
            <button className="btn-primary small" onClick={onRestore}>
              {t("cardModal.restore")}
            </button>
          )}
        </div>
      )}

      {unfitText && <LimitBanner text={unfitText} onDiscard={onClose} />}

      {(incoming.length > 0 || pending.length > 0) && (
        <div className="external-banner">
          {incoming.length > 0 && (
            <div>
              {t("cardModal.incoming", { fields: incoming.map(fieldLabel).join(", ") })}
            </div>
          )}
          {pending.length > 0 && (
            <div className="external-conflict">
              {t("cardModal.bothSides", { fields: pending.map(fieldLabel).join(", ") })}
            </div>
          )}
        </div>
      )}

      <div className="modal-body">
        <div className="modal-main">
          {verdict && activity && <ReviewHead card={card} comments={activity.comments} />}
          {isNew && (
            <div className="card-templates" title={t("tpl.cardTitle")}>
              <span className="muted">{t("tpl.cardLabel")}</span>
              {CARD_TEMPLATES.map((tpl) => (
                <button
                  key={tpl}
                  className="filter-chip"
                  onClick={() => {
                    setDraft((d) => applyTemplate(d, tpl, board));
                    setEditingDesc(true);
                  }}
                >
                  {t(`tpl.cardName.${tpl}`)}
                </button>
              ))}
              {templates.map((tpl) => (
                <button
                  key={tpl.name}
                  className="filter-chip"
                  title={t("ctpl.use")}
                  onClick={() => {
                    setDraft((d) => applyTemplate(d, tpl, board));
                    if (tpl.description) setEditingDesc(true);
                  }}
                >
                  {tpl.name}
                </button>
              ))}
            </div>
          )}
          <h4>
            {t("field.description")}
            {draft.description.trim() && (
              <button className="link md-toggle" onClick={() => setEditingDesc((v) => !v)}>
                {editingDesc ? t("md.preview") : t("md.edit")}
              </button>
            )}
          </h4>
          {editingDesc ? (
            <>
              <textarea aria-label={t("field.description")}
                className="description"
                rows={6}
                placeholder={t("cardModal.descriptionPlaceholder")}
                value={draft.description}
                autoFocus={!!draft.description.trim()}
                onChange={(e) => set({ description: e.target.value })}
                onBlur={(e) => {
                  // Back to reading once written, unless the click was on the toggle itself.
                  if (draft.description.trim() && !(e.relatedTarget as HTMLElement | null)?.closest(".md-toggle")) setEditingDesc(false);
                }}
              />
              <CharCount value={draft.description} max={LIMITS.text} />
              <div className="md-hint muted">{t("md.hint")}</div>
            </>
          ) : (
            <MarkdownView
              text={draft.description}
              onEdit={() => setEditingDesc(true)}
              onToggleTask={(line) => set({ description: toggleTask(draft.description, line) })}
            />
          )}
          {(links || newIndex) && <Mentions text={draft.description} selfId={card.id} index={links?.index ?? newIndex!} onOpen={openLinked} />}

          <CardChecklist
            draft={draft}
            index={links?.index ?? newIndex}
            onChange={(checklist) => set({ checklist })}
            onOpen={openLinked}
            onItemToCard={itemToCard && makeItemCard}
          />

          {links && <LinkSection card={card} {...links} onOpen={openLinked} onFilterParts={links.onFilterParts && (() => leaveFor(links.onFilterParts!))} />}
          {create && newIndex && (
            <LinkSection
              card={draft}
              index={newIndex}
              onLink={(type, target) => setDraft((d) => withLink(d, type, target.id))}
              onUnlink={(targetId) => setDraft((d) => withoutLink(d, targetId))}
              onOpen={openLinked}
            />
          )}
          {attachments && <AttachmentsSection {...attachments} onAdd={async (file) => attach([file])} error={attachError} />}
          {create && <NewFiles files={newFiles} error={attachError} onAdd={attach} onRemove={(f) => setNewFiles((list) => list.filter((x) => x !== f))} />}
          {activity && <ActivitySection {...activity} />}
          {create && (
            <>
              <h4>{t("field.activity")}</h4>
              <textarea aria-label={t("cardModal.firstComment")}
                className="first-comment"
                rows={2}
                placeholder={t("cardModal.firstComment")}
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
              />
              <CharCount value={newComment} max={LIMITS.text} />
            </>
          )}
        </div>

        <aside className="modal-side">
          {claim && <CardClaim claim={card.claimedBy} onTake={claim.onTake} onRelease={claim.onRelease} />}
          {time && <CardTime card={card} {...time} />}
          {claim && activity && <AgentApproval card={card} comments={activity.comments} board={board} cardRef={cardRef} />}
          {create && (
            <>
              <CardClaim claim={draft.claimedBy} onTake={() => set({ claimedBy: create.claim() })} onRelease={() => set({ claimedBy: null })} />
              {create.boards.length > 1 && (
                <>
                  <h4>{t("transfer.board")}</h4>
                  <select aria-label={t("transfer.board")} value={board.id} onChange={(e) => create.onPickBoard(e.target.value)}>
                    {create.boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </>
          )}
          <CardFields draft={draft} card={card} board={board} set={set} onManageLabels={onManageLabels} onWake={() => onSave({ ...card, wakeOn: null })} />

          {activity && <Tracking card={card} board={board} history={activity.history} />}

          <div className="meta">
            <div>{t("cardModal.created", { date: formatDateTime(card.createdAt) })}</div>
            {card.updatedAt && <div>{t("cardModal.updated", { date: formatDateTime(card.updatedAt) })}</div>}
          </div>

          {transfer && !card.archivedAt && (
            <CardTransfer
              boards={otherBoards}
              onDuplicate={() => {
                if (pending.length || unfit) return close(); // a field to choose or to shorten first
                const now = current();
                finish(false, new Set());
                transfer.onDuplicate(now);
              }}
              onMove={async (boardId, columnId) => {
                if (pending.length || unfit) return close();
                await transfer.onMoveToBoard(editsOf(base, cleaned()), boardId, columnId);
              }}
            />
          )}
          <SaveAsTemplate
            title={draft.title}
            templates={templates}
            onSave={(name) => {
              const next = putTemplate(templates, templateOf(draft, board, name));
              const problem = checkTemplates(next);
              if (!problem) onSaveTemplates(next);
              return problem;
            }}
          />
          {!isNew && !card.archivedAt && (
            <button className="btn-ghost full" onClick={archive} title={t("cardModal.archiveTitle")}>
              {t("cardModal.archive")}
            </button>
          )}
        </aside>
      </div>

      <div className="modal-foot">
        {verdict && (
          <VerdictButtons
            onAccept={verdict.onAccept && (() => judge(verdict.onAccept!))}
            onRedo={verdict.onRedo && ((reason) => judge((c) => verdict.onRedo!(c, reason)))}
          />
        )}
        {onSeeOnBoard && (
          <button className="btn-ghost see-on-board" onClick={() => leaveFor(onSeeOnBoard)} title={t("cardModal.seeOnBoardTitle")}>
            {t("cardModal.seeOnBoard", { board: board.name })}
          </button>
        )}
        <button className="btn-primary" onClick={close} title={t("cardModal.saveTitle")}>
          {t("cardModal.save")}
        </button>
      </div>
      </div>
    </Modal>
  );
}
