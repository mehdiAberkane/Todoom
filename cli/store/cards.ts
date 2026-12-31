// One card: created, changed, moved, linked, claimed, commented, with its files.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Attachment, Board, Card, Column, CardComment, HistoryEvent, LinkType, MergeRequest, MergeRequestState } from "../../src/types";
import { cardProblem, attachmentProblem, commentProblem, historyProblem } from "../../src/lib/validate";
import { nextUpdatedAt, uid } from "../../src/lib/ids";
import { prioritiesOf } from "../../src/lib/priority";
import { similarTo } from "../../src/lib/similar";
import { columnFor, missingForReview, reportOf, type HandBack } from "./handBack";
import { blocksNoMore, createsPartCycle, inGroup, inverseOf, isClosed, isFinished, isLinkType, isReviewColumn, parentsIn, withLink, withoutLink } from "../../src/lib/links";
import { archivedNumber, nextNumber, numberLeft, refOf } from "../../src/lib/shortid";
import { capped, commentPath } from "../../src/lib/activity";
import { branchName, MR_STATES, safeBranch, webUrl } from "../../src/lib/dev";
import { claimLabel, mayClaim, newClaim, sameClaimant } from "../../src/lib/claim";
import { duplicateOf, mapByName } from "../../src/lib/transfer";
import { attachmentFilePath, attachmentMetaPath, attachmentsDir, MAX_ATTACHMENT_BYTES, storedName } from "../../src/lib/attachments";
import { archiveDir } from "../../src/lib/coldStorage";
import { applyTemplate } from "../../src/lib/templates";
import { setLang, t } from "../../src/lib/i18n";
import { dropPlan } from "../../src/lib/sorting";
import { createsCycle, dependsOnIn } from "../../src/lib/depGraph";
import { REPEATS, type Repeat } from "../../src/lib/recurring";
import { CARD_COLORS, reorder } from "../../src/lib/utils";
import { addManual, MAX_MANUAL_MINUTES, removeEntry, runningElsewhere, startTimer, stopTimer, timeCsv } from "../../src/lib/timeTracking";
import { CardView, StaleCard, TodoomError, byName, checkCard, mkdirUnder, mustHoldLock, normalize, readJson, refusal, refuseLinks, renameRetrying, shown, writeAtomic } from "./base";
import { BoardStore, DeletionGuard, refuseTooSoon } from "./boards";

const heldNote = (ref: string, board: Board, on: Card) => `${ref} dépend de ${refOf(board, on) ?? on.id} : elle reste en dessous.`;

export interface CardChanges {
  title?: string;
  description?: string;
  /** Added at the end of the description, after a blank line. */
  append?: string;
  addLabels?: string[];
  removeLabels?: string[];
  /** Name of one of the board's priority levels, or null to remove it. */
  priority?: string | null;
  /** YYYY-MM-DD, or null to remove it. */
  due?: string | null;
  /** The day the work starts (YYYY-MM-DD), or null. */
  start?: string | null;
  /** Hours of work, or null. */
  estimate?: number | null;
  /** A reminder (YYYY-MM-DDTHH:MM, local time), or null. */
  remindAt?: string | null;
  /** Git branch name, or null to remove it. */
  branch?: string | null;
  /** Web address of the merge request, or null to remove it. */
  mrUrl?: string | null;
  mrState?: string;
  /** Makes the card a routine (day, week, month), or null to stop it. */
  repeat?: string | null;
  /** One of the app's card colors, or null for the priority's color (TOD-99). */
  color?: string | null;
  /** Creates the labels of addLabels the board doesn't have yet (TOD-96). */
  createLabels?: boolean;
}

/** A card to make, alone (create) or in a batch (createMany). */
export interface NewCard {
  title: string;
  column?: string;
  description?: string;
  labels?: string[];
  priority?: string | null;
  due?: string | null;
  /** A card template by name, one of the user's or « bug », « feature », « audit » (TOD-192): the fields given win over it. */
  template?: string;
  /** A card this one is part of (TOD-266), on any board: linked as soon as it is created. */
  parent?: string;
  /** Texts of the checklist, not ticked (TOD-326); given, they replace the template's. */
  checklist?: string[];
}

/** How cards are created, alone or in a batch. */
export interface CreateOptions {
  createLabels?: boolean;
  /** Set for an agent (TOD-283): a card without a priority is refused, unless the board has no level. The app leaves it optional. */
  needPriority?: boolean;
}

/** The most cards or links one batch takes (TOD-164). */
export const MAX_BATCH = 50;

function batchSize(list: unknown[]) {
  if (!list.length) throw new TodoomError("Liste vide");
  if (list.length > MAX_BATCH) throw new TodoomError(`${list.length} éléments : ${MAX_BATCH} au plus par lot`);
}

/** Runs one item of a batch; a refusal says which, and that nothing was written. */
function inBatch<T>(what: string, run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof TodoomError) throw new TodoomError(`${what} : ${e.message}. Rien n'a été écrit.`);
    throw e;
  }
}

/** One card: created, changed, moved, linked, claimed, commented, with its files. */
export abstract class CardStore extends BoardStore {
  protected priorityId(board: Board, name: string | null | undefined): string | null {
    return name ? byName(prioritiesOf(board), name, `Priorité (tableau « ${board.name} »)`).id : null;
  }

  protected labelIds(board: Board, names: string[]): string[] {
    return names.map((n) => {
      try {
        return byName(board.labels, n, `Étiquette (tableau « ${board.name} »)`).id;
      } catch (e) {
        // Not found (not ambiguous): say how to create it.
        if (e instanceof TodoomError && /introuvable/.test(e.message))
          throw new TodoomError(`${e.message}. Pour la créer : --create-labels (commande) ou createLabels: true (MCP)`);
        throw e;
      }
    });
  }

  create(boardName: string, title: string, opts: Omit<NewCard, "title"> & CreateOptions = {}): CardView {
    const board = this.boardForNewCards(boardName);
    // The parent is found before anything is written: a wrong one creates nothing.
    const parent = opts.parent ? this.parentFor(opts.parent) : undefined;
    const created = opts.createLabels ? this.newLabels(board, opts.labels ?? []) : [];
    // Read once: on Google Drive each read of the folder costs.
    const card = this.newCard({ ...board, labels: [...board.labels, ...created] }, { ...opts, title }, this.cards(board));
    if (opts.needPriority) this.checkPriority(board, card);
    if (!parent) return this.saveWithLabels(board, created, card);
    const grown = withLink(parent.card, "hasPart", card.id);
    checkCard(grown);
    const view = this.saveWithLabels(board, created, withLink(card, "partOf", parent.card.id));
    this.save(parent.board, grown, parent.card);
    return view;
  }

  private parentFor(name: string) {
    const parent = this.card(name);
    if (parent.card.archivedAt) throw new TodoomError(`La carte ${refOf(parent.board, parent.card) ?? parent.card.id} est archivée`);
    return parent;
  }

  /** The cards of a board grouped under a parent card (TOD-266), the parent itself included when it is on it. */
  inGroupOf(parentName: string): (card: Card) => boolean {
    const parent = this.card(parentName).card;
    return (card) => inGroup(card, parent.id);
  }

  /**
   * Several cards at once, under one lock, all checked before any is written (TOD-164).
   * `parent`: the card all of them are part of, unless one gives its own (TOD-326).
   */
  createMany(boardName: string, wanted: NewCard[], opts: CreateOptions & { parent?: string } = {}): CardView[] {
    batchSize(wanted);
    const board = this.boardForNewCards(boardName);
    const created = opts.createLabels ? this.newLabels(board, wanted.flatMap((w) => w.labels ?? [])) : [];
    const known = { ...board, labels: [...board.labels, ...created] };
    const onBoard = this.cards(board);
    const named = new Map<string, ReturnType<CardStore["parentFor"]>>();
    // Each parent as it will be, by its id: written once, with all its new parts.
    const parents = new Map<string, { board: Board; card: Card; before: Card }>();
    const cards = wanted.map((w, i) =>
      inBatch(`Carte ${i + 1}`, () => {
        if (!w.title?.trim()) throw new TodoomError("Titre vide");
        let card = this.newCard(known, w, onBoard);
        const parentName = w.parent ?? opts.parent;
        if (parentName) {
          const found = named.get(parentName) ?? this.parentFor(parentName);
          named.set(parentName, found);
          const parent = parents.get(found.card.id) ?? { ...found, before: found.card };
          const grown = withLink(parent.card, "hasPart", card.id);
          checkCard(grown);
          parents.set(found.card.id, { ...parent, card: grown });
          card = withLink(card, "partOf", found.card.id);
        }
        if (opts.needPriority) this.checkPriority(board, card);
        checkCard(card);
        onBoard.push(card);
        return card;
      }),
    );
    const { board: written, labelId } = this.writeLabels(board, created);
    const views = cards.map((card) => this.view(this.save(written, { ...card, labels: [...new Set(card.labels.map(labelId))] }), written));
    for (const { board: on, card, before } of parents.values()) this.save(on, card, before);
    return views;
  }

  /** Refuses a new card without a priority, with the levels to choose from; one given by its template counts. */
  private checkPriority(board: Board, card: Card) {
    const levels = prioritiesOf(board).map((p) => p.name);
    if (card.priority || !levels.length) return;
    throw new TodoomError(`Priorité manquante : un agent en donne une à chaque carte qu'il crée. Tableau « ${board.name} », de la plus haute à la plus basse : ${levels.join(", ")} (--priority pour la commande, priority pour le MCP)`);
  }

  /** For an agent that created cards without a label: those of the board, and how to set them (TOD-283). Null when all have one. */
  labelSuggestion(boardName: string, cards: Pick<CardView, "id" | "ref" | "labels">[]): { cards: string[]; labels: string[]; how: string } | null {
    const bare = cards.filter((c) => !c.labels.length).map((c) => c.ref ?? c.id);
    if (!bare.length) return null;
    return {
      cards: bare,
      labels: this.board(boardName).labels.map((l) => l.name),
      how: "Optional: labels help the user sort the board. Set those that fit with update_card (addLabels; createLabels: true for one the board lacks), or todoom update <card> --label <name> [--create-labels].",
    };
  }

  /**
   * For an agent that created cards: those of the board, finished, abandoned and archived
   * included, with a near title (TOD-327). Said after the creation, which is never refused for it.
   */
  similarCards(boardName: string, made: Pick<CardView, "id" | "ref" | "title">[]) {
    const board = this.board(boardName);
    const fresh = new Set(made.map((c) => c.id));
    const others = [...this.cards(board).filter((c) => !c.archivedAt), ...this.archivedCards(board)].filter((c) => !fresh.has(c.id));
    const cards = made.flatMap((c) => {
      const near = similarTo(c.title, others).map((o) => ({ ref: refOf(board, o) ?? o.id, title: o.title, column: this.view(o, board).column, state: this.stateOf(o, board) }));
      return near.length ? [{ card: c.ref ?? c.id, near }] : [];
    });
    if (!cards.length) return null;
    return { cards, how: "These cards of the board have a near title: read them (get_card). If one already says it, was done or was refused, archive the new card, or link them (duplicateOf, relatesTo); otherwise nothing to do." };
  }

  protected boardForNewCards(boardName: string): Board {
    const found = this.board(boardName);
    if (found.archivedAt) throw new TodoomError(`Le tableau « ${found.name} » est dans la corbeille`);
    return this.ensureKey(found);
  }

  /** A new card at the bottom of its column, numbered after those of `onBoard`; not written. */
  protected newCard(board: Board, wanted: NewCard, onBoard: Card[]): Card {
    const column = wanted.column ? this.column(board, wanted.column) : board.columns[0];
    if (!column) throw new TodoomError(`Le tableau « ${board.name} » n'a aucune colonne`);
    const at = new Date().toISOString();
    const bare: Card = {
      id: uid(),
      number: nextNumber(onBoard, board.archivedNumber),
      boardId: board.id,
      columnId: column.id,
      order: this.position(board, column.id, "bottom", undefined, onBoard),
      title: wanted.title.trim(),
      description: "",
      labels: this.labelIds(board, wanted.labels ?? []),
      priority: null,
      due: wanted.due ?? null,
      checklist: [],
      links: [],
      branch: null,
      mergeRequest: null,
      claimedBy: null,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    const card = wanted.template ? applyTemplate(bare, this.cardTemplate(wanted.template), board) : bare;
    if (wanted.checklist !== undefined && !(Array.isArray(wanted.checklist) && wanted.checklist.every((t) => typeof t === "string")))
      throw new TodoomError("checklist : une liste de textes");
    const checklist = wanted.checklist?.map((t) => t.trim()).filter(Boolean).map((text) => ({ id: uid(), text, done: false }));
    return { ...card, ...(checklist ? { checklist } : {}), description: wanted.description ?? card.description, priority: this.priorityId(board, wanted.priority) ?? card.priority };
  }

  update(cardId: string, changes: CardChanges): CardView {
    const found = this.card(cardId);
    const card = found.card;
    const created = changes.createLabels ? this.newLabels(found.board, changes.addLabels ?? []) : [];
    const board = { ...found.board, labels: [...found.board.labels, ...created] };
    let description = changes.description ?? card.description;
    if (changes.append) description = joinParagraphs(description, changes.append);
    let labels = card.labels;
    if (changes.addLabels?.length) labels = [...new Set([...labels, ...this.labelIds(board, changes.addLabels)])];
    if (changes.removeLabels?.length) {
      const gone = new Set(this.labelIds(board, changes.removeLabels));
      labels = labels.filter((l) => !gone.has(l));
    }
    const next: Card = {
      ...card,
      title: changes.title !== undefined ? changes.title.trim() : card.title,
      description,
      labels,
      priority: changes.priority !== undefined ? this.priorityId(board, changes.priority) : card.priority,
      due: changes.due !== undefined ? changes.due : card.due,
      ...(changes.start !== undefined ? { start: changes.start } : {}),
      ...(changes.estimate !== undefined ? { estimate: changes.estimate } : {}),
      ...(changes.remindAt !== undefined ? { remindAt: changes.remindAt } : {}),
      branch: changes.branch !== undefined ? branchOf(changes.branch) : card.branch,
      mergeRequest: mergeRequestAfter(card.mergeRequest, changes),
      ...(changes.repeat !== undefined ? { repeat: repeatOf(changes.repeat) } : {}),
      ...(changes.color !== undefined ? { color: cardColorOf(changes.color) } : {}),
    };
    return this.saveWithLabels(found.board, created, next, card);
  }

  move(cardId: string, columnName: string, where: "top" | "bottom" = "bottom"): CardView {
    const { card, board } = this.card(cardId);
    const column = this.column(board, columnName);
    const next = { ...card, columnId: column.id, order: this.position(board, column.id, where, card.id) };
    // Moved by hand: a routine's next card that was still waiting comes now.
    if (card.wakeOn) next.wakeOn = null;
    const view = this.view(this.save(board, next, card), board);
    // Asked at the top of a column where it waits on a card: shown below it, and said.
    const placed = where === "top" ? this.withHeldNote(view, board, column) : view;
    if (!isReviewColumn(column) || column.id === card.columnId) return placed;
    const missing = missingForReview(card, board, this.comments(board, card.id));
    return missing ? { ...placed, note: [placed.note, missing].filter(Boolean).join(" ") } : placed;
  }

  /**
   * Hands a card back in one go (TOD-328): its report in three parts, its pull request,
   * the column of the review (or « Echec »), its timer stopped, and nobody on it any more.
   * All checked before anything is written; the report first, so a card never arrives without it.
   */
  handBack(cardId: string, back: HandBack): CardView {
    const { card, board } = this.card(cardId);
    const ref = refOf(board, card) ?? card.id;
    for (const [name, value] of [["done", back.done], ["tested", back.tested], ["toCheck", back.toCheck]] as const)
      if (!value?.trim()) throw new TodoomError(`${name} manque : ce qui a été fait, testé, et reste à vérifier est toujours dit (« rien » s'écrit).`);
    const who = { ...this.who.author, ...(back.conversation ? { conversation: back.conversation } : {}) };
    if (card.claimedBy && !sameClaimant(card.claimedBy, who)) throw new TodoomError(`${ref} est pris par ${claimLabel(card.claimedBy)}, pas par toi (même conversation demandée) : rien n'a été écrit.`);
    const column = back.column ? this.column(board, back.column) : columnFor(board, back.failed);
    if (!column) throw new TodoomError(`Le tableau « ${board.name} » n'a pas de colonne ${back.failed ? "« Echec »" : "de relecture (« A verifier »)"} : donne column. Colonnes : ${board.columns.map((c) => c.name).join(", ")}`);
    const next: Card = {
      ...stopTimer(card, { host: this.who.author.host, ...(this.who.author.agent ? { agent: this.who.author.agent } : {}) }),
      claimedBy: null,
      mergeRequest: mergeRequestAfter(card.mergeRequest, { mrUrl: back.mergeRequestUrl }),
      ...(column.id === card.columnId ? {} : { columnId: column.id, order: this.position(board, column.id, "bottom", card.id) }),
      ...(card.wakeOn ? { wakeOn: null } : {}),
    };
    checkCard(next);
    this.comment(card.id, reportOf(back, this.language()));
    const view = this.view(this.save(board, next, card), board);
    const missing = back.failed ? null : missingForReview(next, board, this.comments(board, card.id));
    return missing ? { ...view, note: missing } : view;
  }

  /** Adds why a card is not where it was asked: it stays below the cards it waits on (TOD-172). */
  protected withHeldNote(view: CardView, board: Board, column: Column): CardView {
    const cards = this.cards(board).filter((c) => c.columnId === column.id && !c.archivedAt);
    const card = cards.find((c) => c.id === view.id);
    const on = card?.links.filter((l) => l.type === "dependsOn").map((l) => cards.find((c) => c.id === l.cardId)).filter((c): c is Card => !!c);
    const { waits } = dropPlan(cards, [view.id, ...cards.filter((c) => c.id !== view.id).map((c) => c.id)], [view.id], column, board);
    return waits && on?.length ? { ...view, note: heldNote(view.ref ?? view.id, board, cards.find((c) => c.id === waits.on)!) } : view;
  }

  /**
   * Moves a card to another board, at the bottom of a column. Same rules as the
   * app: same id (links keep working), labels and priority by name, comments,
   * history and attachments moved along, the new board's next number.
   */
  moveToBoard(cardId: string, boardName: string, columnName?: string): CardView {
    const { card, board: source } = this.card(cardId);
    const found = this.board(boardName);
    if (found.archivedAt) throw new TodoomError(`Le tableau « ${found.name} » est dans la corbeille`);
    const resumed = this.finishMove(card.id, source, found);
    if (resumed) return resumed;
    if (found.id === source.id) return columnName ? this.move(cardId, columnName) : this.view(card, source);
    const target = this.ensureKey(found);
    const column = columnName ? this.column(target, columnName) : target.columns[0];
    if (!column) throw new TodoomError(`Le tableau « ${target.name} » n'a aucune colonne`);
    const onTarget = this.cards(target);
    const moved: Card = {
      ...card,
      ...mapByName(card, source, target),
      boardId: target.id,
      columnId: column.id,
      order: this.position(target, column.id, "bottom", undefined, onTarget),
      number: nextNumber(onTarget, target.archivedNumber),
    };
    const saved = { ...moved, updatedAt: nextUpdatedAt(card.updatedAt) };
    const problem = cardProblem(saved);
    if (problem) throw new TodoomError(refusal("Carte", problem));
    // Everything checked before anything moves: a refusal leaves the card as it was.
    const sourcePath = join(this.boardDir(source.id), "cards", `${card.id}.json`);
    const targetPath = join(this.boardDir(target.id), "cards", `${card.id}.json`);
    if (existsSync(targetPath)) throw new TodoomError(`Le tableau « ${target.name} » a déjà une carte ${card.id} : rien n'est déplacé.`);
    // Comments, history and attachments: their folders move as they are.
    const folders = ["comments", "history", "attachments"]
      .map((kind) => ({ kind, from: join(this.boardDir(source.id), kind, card.id), to: join(this.boardDir(target.id), kind, card.id) }))
      .filter(({ from, to }) => {
        refuseLinks(this.dir, from);
        refuseLinks(this.dir, to);
        return existsSync(from);
      });
    for (const { kind, to } of folders) {
      if (existsSync(to)) throw new TodoomError(`Le tableau « ${target.name} » a déjà un dossier ${kind}/${card.id} : rien n'est déplacé.`);
    }
    this.readHistory(source, card.id);
    // Read again just before moving: changed since (by the app), the operation starts over.
    this.beforeWrite?.(card);
    if (this.stamp(source, card.id) !== card.updatedAt) {
      throw new StaleCard(`La carte ${card.id} a changé pendant le déplacement : réessaie.`);
    }
    this.keepNumber(source, card);
    // The new card first and the old one last: cut short, the card is on both boards, never on none.
    mkdirUnder(this.dir, dirname(targetPath));
    writeAtomic(this.dir, targetPath, saved);
    const done: { from: string; to: string }[] = [];
    try {
      for (const { from, to } of folders) {
        mkdirUnder(this.dir, dirname(to));
        renameRetrying(from, to);
        done.push({ from, to });
      }
    } catch (e) {
      // Put back what already moved: the card stays whole on its board.
      for (const { from, to } of done.reverse()) {
        try {
          renameSync(to, from);
        } catch {
          /* left where it is: the error says what failed */
        }
      }
      rmSync(targetPath, { force: true });
      throw e;
    }
    this.putAwayCopies(source, card.id);
    rmSync(sourcePath, { force: true });
    this.recordMove(card, source, saved, target);
    return this.view(saved, target);
  }

  /** The number of a card leaving its board is never given again there (TOD-228), as with an archived one. */
  protected keepNumber(source: Board, card: Card) {
    const left = numberLeft(source, card, this.cards(source));
    if (left !== null) this.writeBoard(source, (raw) => ({ ...raw, archivedNumber: Math.max(left, Number(raw.archivedNumber) || 0) }));
  }

  protected recordMove(before: Card, source: Board, after: Card, target: Board) {
    const column = (b: Board, id: string) => b.columns.find((c) => c.id === id)?.name ?? "?";
    this.appendEvents(target, after, [
      { at: new Date().toISOString(), by: this.who.author, field: "board", from: `${source.name} / ${column(source, before.columnId)}`, to: `${target.name} / ${column(target, after.columnId)}` },
    ]);
  }

  /**
   * A move to `target` cut short (crash, folder held by Drive) leaves the card on both
   * boards: asked again, it is finished. Null when there is nothing of the kind.
   */
  protected finishMove(cardId: string, found: Board, target: Board): CardView | null {
    const source = found.id !== target.id ? found : this.boards(true).find((b) => b.id !== target.id && this.cardFiles(b, cardId).size);
    if (!source || !this.cardFiles(target, cardId).size || !this.cardFiles(source, cardId).size) return null;
    const old = this.readCard(source, cardId);
    const there = this.readCard(target, cardId);
    // Same id, created at another moment: two cards, not one move.
    if (old.createdAt !== there.createdAt) return null;
    const folders = ["comments", "history", "attachments"].map((kind) => ({ kind, from: join(this.boardDir(source.id), kind, cardId), to: join(this.boardDir(target.id), kind, cardId) }));
    for (const { from, to } of folders) for (const path of [from, to]) refuseLinks(this.dir, path);
    this.keepNumber(source, old);
    let kept = there;
    // Changed on its old board since the move was cut: that content is the latest.
    if ((old.updatedAt ?? "") > (there.updatedAt ?? "")) {
      kept = { ...old, ...mapByName(old, source, target), boardId: target.id, columnId: there.columnId, order: there.order, number: there.number, updatedAt: nextUpdatedAt(old.updatedAt) };
      checkCard(kept);
      writeAtomic(this.dir, join(this.boardDir(target.id), "cards", `${cardId}.json`), kept);
    }
    for (const { kind, from, to } of folders) this.carry(from, to, kind === "history");
    this.putAwayCopies(source, cardId);
    rmSync(join(this.boardDir(source.id), "cards", `${cardId}.json`), { force: true });
    this.recordMove(old, source, kept, target);
    return this.view(kept, target);
  }

  /** Moves what a folder still holds into the other one, which keeps its own files; two histories of one writer are joined. */
  protected carry(from: string, to: string, history: boolean) {
    refuseLinks(this.dir, from);
    refuseLinks(this.dir, to);
    if (!existsSync(from)) return;
    mkdirUnder(this.dir, to);
    for (const name of readdirSync(from)) {
      const [source, dest] = [join(from, name), join(to, name)];
      if (!existsSync(dest)) {
        renameRetrying(source, dest);
      } else if (history && name.endsWith(".json")) {
        const [a, b] = [readJson(this.dir, source), readJson(this.dir, dest)] as { events: HistoryEvent[] }[];
        if (historyProblem(a) || historyProblem(b)) continue;
        const events = [...new Map([...a.events, ...b.events].map((e) => [JSON.stringify(e), e])).values()].sort((x, y) => x.at.localeCompare(y.at));
        writeAtomic(this.dir, dest, { ...b, events: capped(events) });
      }
    }
    rmSync(from, { recursive: true, force: true });
  }

  archive(cardId: string): CardView {
    const { card, board } = this.card(cardId);
    if (card.archivedAt) return this.view(card, board);
    const saved = this.save(board, { ...card, archivedAt: new Date().toISOString() }, card);
    // Its number is never given again, even once archived cards are no longer read (TOD-124).
    const archived = archivedNumber(board, [saved]);
    if (archived > (board.archivedNumber ?? 0)) this.writeBoard(board, (raw) => ({ ...raw, archivedNumber: Math.max(archived, Number(raw.archivedNumber) || 0) }));
    return this.view(saved, board);
  }

  /** Back on the board, at the bottom of its column (the first one if its column is gone). */
  restore(cardId: string): CardView {
    const found = this.anyCard(cardId);
    // Filed away (TOD-122): brought back first, then put back on the board like any archived card.
    if (found.cold) this.bringBack(found.board, found.card.id);
    const { card, board } = found.cold ? { card: this.readCard(found.board, found.card.id), board: found.board } : found;
    if (!card.archivedAt) return this.view(card, board);
    const columnId = board.columns.some((c) => c.id === card.columnId) ? card.columnId : board.columns[0]?.id;
    if (!columnId) throw new TodoomError(`Le tableau « ${board.name} » n'a aucune colonne`);
    const next = { ...card, archivedAt: null, columnId, order: this.position(board, columnId, "bottom", card.id) };
    return this.view(this.save(board, next, card), board);
  }

  /**
   * The card with its links spelled out: the other card's title, board, column,
   * whether it is finished, and whether it still blocks (unblocked: finished, or
   * in « A verifier » on a board that says so, TOD-102).
   */
  detail(card: Card, board: Board, cold = false) {
    // The boards read once for every link, not once per link (TOD-95).
    const boards = card.links.length ? this.boards(true) : [];
    const links = card.links.map((l) => {
      try {
        // A card filed away is archived, so finished (TOD-122).
        const other = this.anyCard(l.cardId, boards);
        return {
          type: l.type,
          cardId: l.cardId,
          ref: refOf(other.board, other.card),
          title: other.card.title,
          board: other.board.name,
          column: other.board.columns.find((c) => c.id === other.card.columnId)?.name ?? null,
          finished: isFinished(other.card, other.board),
          unblocked: blocksNoMore(other.card, other.board),
          // Given up (an « abandoned » column): never done, out of a parent's count (TOD-266).
          ...(l.type === "hasPart" && isClosed(other.card, other.board) && !isFinished(other.card, other.board) ? { closed: true } : {}),
        };
      } catch {
        return { type: l.type, cardId: l.cardId, missing: true };
      }
    });
    const attachments = this.attachmentsOf(board, card, cold).map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size }));
    // Known from the search by number: a card asked by its id isn't worth reading the whole board.
    const twins = this.twins.get(card.id) ?? [];
    return {
      ...this.view(card, board),
      ...(twins.length
        ? { warning: `Numéro ${refOf(board, card) ?? card.number} porté aussi par ${twins.join(", ")} : la plus ancienne le garde, l'application renumérote les autres à son ouverture.` }
        : {}),
      ...(cold ? { filedAway: true } : {}),
      links,
      // Each stretch of time, to remove one with removeTime (TOD-267).
      ...(card.time?.length ? { timeEntries: card.time } : {}),
      // A card that groups others (TOD-266): its finished parts out of all but those given up.
      ...(card.links.some((l) => l.type === "hasPart") ? { parts: partCount(links) } : {}),
      comments: this.comments(board, card.id, cold),
      attachments,
      history: this.history(board, card.id, cold),
    };
  }

  /** Links two cards, on any boards; the link is written on both, each in its own direction. */
  link(cardId: string, type: string, otherId: string) {
    const kind = linkType(type);
    const a = this.card(cardId);
    const b = this.card(otherId);
    if (a.card.id === b.card.id) throw new TodoomError("Une carte ne peut pas être liée à elle-même");
    // A depends on B while B already waits on A: nothing could ever start (TOD-73).
    const index = new Map(this.boards().flatMap((board) => this.cards(board).map((card) => [card.id, { card, board }] as const)));
    if (createsCycle(a.card.id, kind, b.card.id, dependsOnIn(index))) {
      // « A depends on B »: B already waits on A. « A blocks B »: A already waits on B.
      const [first, then] = kind === "blocks" ? [a, b] : [b, a];
      throw new TodoomError(`Lien refusé : ${refOf(first.board, first.card) ?? first.card.id} dépend déjà, directement ou par d'autres cartes, de ${refOf(then.board, then.card) ?? then.card.id}. Les deux cartes s'attendraient l'une l'autre.`);
    }
    if (createsPartCycle(a.card.id, kind, b.card.id, parentsIn(index))) throw partCycle(a, b);
    const saved = this.save(a.board, withLink(a.card, kind, b.card.id), a.card);
    this.save(b.board, withLink(b.card, inverseOf(kind), a.card.id), b.card);
    return this.detail(saved, a.board);
  }

  /** Several links at once, under one lock: all checked, cycles included, before any is written (TOD-164). */
  linkMany(wanted: { card: string; type: string; other: string }[]) {
    batchSize(wanted);
    const boards = this.boards();
    const index = new Map(boards.flatMap((board) => this.cards(board).map((card) => [card.id, { card, board }] as const)));
    const before = new Map<string, Card>();
    const links = wanted.map((w, i) =>
      inBatch(`Lien ${i + 1}`, () => {
        const kind = linkType(w.type);
        const [a, b] = [w.card, w.other].map((name) => {
          const { card, board } = this.card(name, boards);
          if (!before.has(card.id)) before.set(card.id, card);
          // As the links before it in this batch left it.
          return index.get(card.id) ?? { card, board };
        });
        if (a.card.id === b.card.id) throw new TodoomError("Une carte ne peut pas être liée à elle-même");
        if (createsCycle(a.card.id, kind, b.card.id, dependsOnIn(index))) throw new TodoomError(`Lien refusé : ${refOf(a.board, a.card)} et ${refOf(b.board, b.card)} s'attendraient l'une l'autre`);
        if (createsPartCycle(a.card.id, kind, b.card.id, parentsIn(index))) throw partCycle(a, b);
        index.set(a.card.id, { board: a.board, card: withLink(a.card, kind, b.card.id) });
        index.set(b.card.id, { board: b.board, card: withLink(b.card, inverseOf(kind), a.card.id) });
        return { card: refOf(a.board, a.card) ?? a.card.id, type: kind, other: refOf(b.board, b.card) ?? b.card.id };
      }),
    );
    for (const [id, previous] of before) {
      const { card, board } = index.get(id)!;
      this.save(board, card, previous);
    }
    return links;
  }

  /** Removes the link between two cards, from both. */
  unlink(cardId: string, otherId: string) {
    const a = this.card(cardId);
    // The other card may be gone: then only its raw id (or a start of it) can name it.
    let otherFull = otherId;
    try {
      otherFull = this.card(otherId).card.id;
    } catch {
      /* not found: match the raw id below */
    }
    const target = a.card.links.find((l) => l.cardId === otherFull || (otherId.length >= 4 && l.cardId.startsWith(otherId)));
    if (!target) throw new TodoomError(`Pas de lien entre ${a.card.id} et ${otherId}`);
    const saved = this.save(a.board, withoutLink(a.card, target.cardId), a.card);
    try {
      const b = this.card(target.cardId);
      if (b.card.links.some((l) => l.cardId === a.card.id)) this.save(b.board, withoutLink(b.card, a.card.id), b.card);
    } catch {
      /* the other card is gone: nothing to clean there */
    }
    return this.detail(saved, a.board);
  }

  /**
   * Takes the card: this computer, agent and conversation work on it. Refused
   * when someone else holds it, unless forced. Optionally moves it at the same
   * time, so "take and put in En cours" is one write.
   */
  claim(cardId: string, opts: { column?: string; force?: boolean; conversation?: string } = {}): CardView {
    const { card, board } = this.card(cardId);
    const who = { ...this.who.author, ...(opts.conversation ? { conversation: opts.conversation } : {}) };
    if (!mayClaim(card.claimedBy, who, opts.force)) {
      const ref = refOf(board, card) ?? card.id;
      throw new TodoomError(
        `${ref} est déjà pris par ${claimLabel(card.claimedBy!)} depuis ${card.claimedBy!.at} : laisse-le, ou force avec --force (force: true).`,
      );
    }
    let next: Card = { ...card, claimedBy: newClaim(who) };
    if (opts.column) {
      const column = this.column(board, opts.column);
      if (column.id !== card.columnId) next = { ...next, columnId: column.id, order: this.position(board, column.id, "bottom", card.id) };
    }
    return this.view(this.save(board, next, card), board);
  }

  /**
   * Starts or stops this writer's timer on a card (TOD-267). An agent's time is signed with
   * its name (TODOOM_AGENT), apart from the user's. Starting stops this writer's timer on
   * any other card: one at a time.
   */
  timer(cardId: string, action: "start" | "stop"): CardView {
    const { card, board } = this.card(cardId);
    const who = { host: this.who.author.host, ...(this.who.author.agent ? { agent: this.who.author.agent } : {}) };
    if (action === "stop") {
      const stopped = stopTimer(card, who);
      return this.view(stopped === card ? card : this.save(board, stopped, card), board);
    }
    for (const other of this.boards()) {
      for (const running of runningElsewhere(this.cards(other), who, card.id)) this.save(other, stopTimer(running, who), running);
    }
    const started = startTimer(this.card(card.id).card, who);
    return this.view(started === card ? card : this.save(board, started, card), board);
  }

  /** Minutes worked written by hand on a card, ending now (TOD-267). */
  addTime(cardId: string, minutes: number): CardView {
    const { card, board } = this.card(cardId);
    const who = { host: this.who.author.host, ...(this.who.author.agent ? { agent: this.who.author.agent } : {}) };
    const added = addManual(card, who, minutes);
    if (!added) throw new TodoomError(`Durée refusée : ${minutes}. De 1 à ${MAX_MANUAL_MINUTES} minutes.`);
    return this.view(this.save(board, added, card), board);
  }

  /** Removes a stretch of time from a card, by its id (get_card gives them in timeEntries). */
  removeTime(cardId: string, entryId: string): CardView {
    const { card, board } = this.card(cardId);
    if (!card.time?.some((e) => e.id === entryId)) throw new TodoomError(`Temps introuvable sur la carte : ${entryId}`);
    return this.view(this.save(board, removeEntry(card, entryId), card), board);
  }

  /** The time worked from `from` to `to` (YYYY-MM-DD, included) as CSV, on the boards named or all of them (TOD-267). */
  timeReport(from: string, to: string, boardNames: string[] = [], sep = ";"): string {
    for (const day of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new TodoomError(`Date invalide : ${day} (AAAA-MM-JJ attendu)`);
    if (from > to) throw new TodoomError(`Période vide : ${from} après ${to}`);
    const boards = boardNames.length ? boardNames.map((n) => this.board(n)) : this.boards();
    return timeCsv(boards.map((board) => ({ board, cards: [...this.cards(board), ...this.archivedCards(board)] })), from, to, sep);
  }

  /** The card's branch, or the name it should get; `save` records that name on the card. */
  branch(cardId: string, opts: { save?: boolean } = {}): string {
    const { card, board } = this.card(cardId);
    if (card.branch) return card.branch;
    const name = branchName(card, board);
    if (opts.save) this.update(card.id, { branch: name });
    return name;
  }

  /** Nobody works on the card any more. Only its holder may release it, unless forced. */
  release(cardId: string, opts: { force?: boolean; conversation?: string } = {}): CardView {
    const { card, board } = this.card(cardId);
    if (!card.claimedBy) return this.view(card, board);
    const who = { ...this.who.author, ...(opts.conversation ? { conversation: opts.conversation } : {}) };
    if (!opts.force && !sameClaimant(card.claimedBy, who)) {
      throw new TodoomError(`Pris par ${claimLabel(card.claimedBy)}, pas par toi : force avec --force (force: true) pour le libérer.`);
    }
    return this.view(this.save(board, { ...card, claimedBy: null }, card), board);
  }

  /**
   * Changes a card's checklist (TOD-70): adds items, ticks, unticks or removes
   * them. An item is named by its position (1 is the first), its id, or the
   * unique start of its text (case and accents ignored). Removals come last, so
   * positions given in one call all mean the checklist as it was.
   */
  checklist(cardId: string, changes: { add?: string[]; check?: string[]; uncheck?: string[]; remove?: string[] }) {
    const { card, board } = this.card(cardId);
    const items = card.checklist;
    const find = (wanted: string) => {
      const w = wanted.trim();
      if (/^\d+$/.test(w) && Number(w) >= 1 && Number(w) <= items.length) return items[Number(w) - 1];
      const byId = items.find((i) => i.id === w);
      if (byId) return byId;
      const found = items.filter((i) => normalize(i.text).startsWith(normalize(w)));
      if (found.length === 1) return found[0];
      throw new TodoomError(
        found.length ? `« ${wanted} » désigne plusieurs éléments de la checklist` : `Pas d'élément « ${wanted} » dans la checklist (${items.length} élément${items.length > 1 ? "s" : ""})`,
      );
    };
    const ticked = new Map<string, boolean>();
    for (const w of changes.check ?? []) ticked.set(find(w).id, true);
    for (const w of changes.uncheck ?? []) ticked.set(find(w).id, false);
    const gone = new Set((changes.remove ?? []).map((w) => find(w).id));
    const added = (changes.add ?? []).map((text) => text.trim()).filter(Boolean).map((text) => ({ id: uid(), text, done: false }));
    if (!ticked.size && !gone.size && !added.length) throw new TodoomError("Rien à changer dans la checklist");
    const checklist = [...items.filter((i) => !gone.has(i.id)).map((i) => (ticked.has(i.id) ? { ...i, done: ticked.get(i.id)! } : i)), ...added];
    return this.detail(this.save(board, { ...card, checklist }, card), board);
  }

  /**
   * Puts a card just before or after another one of the same board, in that one's
   * column (TOD-70). In a column kept sorted (by priority…), this only orders it
   * among the cards tied with it; « by hand », it is exactly there.
   */
  place(cardId: string, where: "before" | "after", otherId: string): CardView {
    const { card, board } = this.card(cardId);
    const other = this.card(otherId);
    if (other.board.id !== board.id) throw new TodoomError("Les deux cartes ne sont pas sur le même tableau : déplace-la d'abord avec --board");
    if (other.card.id === card.id) throw new TodoomError("Une carte ne peut pas être placée par rapport à elle-même");
    const column = board.columns.find((c) => c.id === other.card.columnId);
    const here = this.cards(board).filter((c) => c.columnId === other.card.columnId && !c.archivedAt && c.id !== card.id);
    const moved: Card = { ...card, columnId: other.card.columnId, ...(card.wakeOn ? { wakeOn: null } : {}) };
    const wanted = here.map((c) => c.id);
    wanted.splice(wanted.indexOf(other.card.id) + (where === "after" ? 1 : 0), 0, card.id);
    const plan = column ? dropPlan([...here, moved], wanted, [card.id], column, board) : { ids: wanted, waits: null };
    const orderOf = new Map([...here, moved].map((c) => [c.id, c.order]));
    const updates = new Map(reorder(plan.ids, card.id, (id) => orderOf.get(id)));
    for (const c of here) if (updates.has(c.id)) this.save(board, { ...c, order: updates.get(c.id)! }, c);
    const view = this.view(this.save(board, { ...moved, order: updates.get(card.id) ?? moved.order }, card), board);
    const on = plan.waits && here.find((c) => c.id === plan.waits!.on);
    return on ? { ...view, note: heldNote(view.ref ?? view.id, board, on) } : view;
  }

  /** Adds a comment, dated and signed (computer, agent, conversation), in a file of its own. */
  comment(cardId: string, text: string): CardComment & { ref: string | null } {
    if (!text.trim()) throw new TodoomError("Le commentaire est vide");
    const { card, board } = this.card(cardId);
    const comment: CardComment = { id: uid(), cardId: card.id, createdAt: new Date().toISOString(), author: this.who.author, text: text.trim() };
    // One the readers would refuse would be written, then never shown.
    const problem = commentProblem(comment);
    if (problem) throw new TodoomError(refusal("Commentaire", problem));
    const path = join(this.dir, commentPath(comment, board.id));
    mkdirUnder(this.dir, dirname(path));
    writeAtomic(this.dir, path, comment);
    return { ...comment, ref: refOf(board, card) };
  }

  /** Corrects a comment of this writer (same computer, same agent), kept dated and signed (TOD-165). */
  editComment(cardId: string, commentId: string, text: string) {
    if (!text.trim()) throw new TodoomError("Le commentaire est vide");
    const { card, board } = this.card(cardId);
    const comment = this.comments(board, card.id).find((c) => c.id === commentId.trim());
    if (!comment) throw new TodoomError(`Commentaire « ${commentId} » introuvable sur ${refOf(board, card) ?? card.id}`);
    const mine = comment.author.host === this.who.author.host && (comment.author.agent ?? null) === (this.who.author.agent ?? null);
    if (!mine) {
      const by = [comment.author.host, comment.author.agent].filter(Boolean).join(" / ");
      throw new TodoomError(`Ce commentaire est signé ${by} : seul son auteur le modifie.`);
    }
    const next: CardComment = { ...comment, text: text.trim(), editedAt: new Date().toISOString() };
    const problem = commentProblem(next);
    if (problem) throw new TodoomError(refusal("Commentaire", problem));
    writeAtomic(this.dir, join(this.dir, commentPath(next, board.id)), next);
    return { ...next, ref: refOf(board, card) };
  }

  /**
   * Deletes a comment (TOD-99): only one signed by this writer (same computer,
   * same agent), unless forced.
   */
  deleteComment(cardId: string, commentId: string, opts: { force?: boolean } = {}) {
    const { card, board } = this.card(cardId);
    const comment = this.comments(board, card.id).find((c) => c.id === commentId.trim());
    if (!comment) throw new TodoomError(`Commentaire « ${commentId} » introuvable sur ${refOf(board, card) ?? card.id}`);
    const mine = comment.author.host === this.who.author.host && (comment.author.agent ?? null) === (this.who.author.agent ?? null);
    if (!mine && !opts.force) {
      const by = [comment.author.host, comment.author.agent].filter(Boolean).join(" / ");
      throw new TodoomError(`Ce commentaire est signé ${by} : seul son auteur le supprime (ou avec force, si l'utilisateur le demande).`);
    }
    const path = join(this.dir, commentPath(comment, board.id));
    refuseLinks(this.dir, path);
    const kept = this.keepInTrash([commentPath(comment, board.id)], `${refOf(board, card) ?? card.id} : commentaire de ${[comment.author.host, comment.author.agent].filter(Boolean).join(" / ")}`);
    rmSync(path, { force: true });
    return { deleted: comment.id, ref: refOf(board, card), comments: this.comments(board, card.id), localTrash: kept };
  }

  /**
   * A copy of the card, as the app's « Dupliquer »: same content, checklist
   * unticked, without its links, claim, branch or PR, comments or files; « (copie) »
   * after its title. On its board (or another one: labels and priority by name),
   * in its column (or the one given), at the bottom, with the board's next number.
   */
  duplicate(cardId: string, opts: { board?: string; column?: string } = {}): CardView {
    const { card, board: source } = this.card(cardId);
    const found = opts.board ? this.board(opts.board) : source;
    if (found.archivedAt) throw new TodoomError(`Le tableau « ${found.name} » est dans la corbeille`);
    const target = this.ensureKey(found);
    const column = opts.column
      ? this.column(target, opts.column)
      : (target.columns.find((c) => c.id === card.columnId) ?? target.columns[0]);
    if (!column) throw new TodoomError(`Le tableau « ${target.name} » n'a aucune colonne`);
    setLang(this.language());
    const onTarget = this.cards(target);
    const copy = duplicateOf(
      { ...card, ...(target.id !== source.id ? mapByName(card, source, target) : {}), boardId: target.id, columnId: column.id },
      t("transfer.copyTitle", { title: card.title }),
      this.position(target, column.id, "bottom", undefined, onTarget),
      nextNumber(onTarget, target.archivedNumber),
    );
    copy.checklist = copy.checklist.map((i) => ({ ...i, done: false }));
    // A routine's next card still waiting: its copy is on the board now.
    delete copy.wakeOn;
    return this.view(this.save(target, copy), target);
  }

  /**
   * Deletes a card for good (TOD-99), with its comments, history and attached
   * files. Only an archived card: archiving first is the app's « are you sure ».
   * Links other cards have to it stay, as in the app, and lead nowhere.
   */
  deleteCard(cardId: string, guard: DeletionGuard = {}) {
    const found = this.anyCard(cardId);
    if (found.card.archivedAt) refuseTooSoon(found.card.archivedAt, guard, `${refOf(found.board, found.card) ?? found.card.id} est archivée`);
    if (found.cold) {
      // Filed away (TOD-122): its folder in the archive holds all that goes with it.
      const dir = join(this.dir, archiveDir(found.board.id, found.card.id));
      refuseLinks(this.dir, dir);
      const kept = this.keepInTrash([archiveDir(found.board.id, found.card.id)], `${refOf(found.board, found.card) ?? found.card.id} « ${found.card.title} »`);
      rmSync(dir, { recursive: true, force: true });
      return { deleted: found.card.id, ref: refOf(found.board, found.card), title: found.card.title, localTrash: kept };
    }
    const { card, board } = found;
    if (!card.archivedAt) throw new TodoomError(`${refOf(board, card) ?? card.id} n'est pas archivée : archive-la d'abord (todoom archive / archive_card), puis supprime-la.`);
    const path = join(this.boardDir(board.id), "cards", `${card.id}.json`);
    const folders = ["comments", "history", "attachments"].map((kind) => join(this.boardDir(board.id), kind, card.id));
    for (const f of [path, ...folders]) refuseLinks(this.dir, f);
    this.beforeWrite?.(card);
    if (this.stamp(board, card.id) !== card.updatedAt) throw new StaleCard(`La carte ${card.id} a changé pendant la suppression : réessaie.`);
    // A copy left behind would bring the card back.
    this.putAwayCopies(board, card.id);
    const kept = this.keepInTrash(
      [`boards/${board.id}/cards/${card.id}.json`, ...["comments", "history", "attachments"].map((kind) => `boards/${board.id}/${kind}/${card.id}`)],
      `${refOf(board, card) ?? card.id} « ${card.title} »`,
    );
    // The card last: until then it is still listed, and the command can be run again.
    for (const f of folders) rmSync(f, { recursive: true, force: true });
    rmSync(path, { force: true });
    return { deleted: card.id, ref: refOf(board, card), title: card.title, localTrash: kept };
  }

  /** The files attached to a card, with where each one is on this computer (to read it). */
  attachments(cardId: string) {
    const { card, board } = this.card(cardId);
    return this.attachmentsOf(board, card).map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      size: a.size,
      createdAt: a.createdAt,
      author: a.author,
      path: join(this.dir, attachmentFilePath(a, board.id)),
    }));
  }

  protected attachmentsOf(board: Board, card: Card, cold = false): Attachment[] {
    return this.jsonFiles(cold ? this.followers(board, "attachments", card.id, true) : join(this.dir, attachmentsDir(board.id, card.id)))
      .filter((raw) => !attachmentProblem(raw) && (raw as Attachment).cardId === card.id && isAttachmentFile((raw as Attachment).file))
      .map((raw) => raw as Attachment)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * Attaches a file of this computer to a card, as the app does (TOD-99): at most
   * 10 MB, stored under a cleaned name in the card's folder, never over an
   * existing file; its description written after it.
   */
  attach(cardId: string, file: string, opts: { name?: string } = {}) {
    const { card, board } = this.card(cardId);
    const bytes = readSource(file);
    const size = bytes.length;
    const id = uid();
    const name = (opts.name ?? basename(file)).trim() || "fichier";
    const attachment: Attachment = {
      id,
      cardId: card.id,
      name,
      type: mediaType(name),
      size,
      file: storedName(id, name),
      createdAt: new Date().toISOString(),
      author: this.who.author,
    };
    if (attachmentProblem(attachment) || !isAttachmentFile(attachment.file)) throw new TodoomError(`Nom de pièce jointe refusé : ${name}`);
    const target = join(this.dir, attachmentFilePath(attachment, board.id));
    mkdirUnder(this.dir, dirname(target));
    refuseLinks(this.dir, target);
    if (existsSync(target)) throw new TodoomError(`${shown(this.dir, target)} existe déjà`);
    const tmp = `${target}.${process.pid}.part`;
    mustHoldLock(target);
    rmSync(tmp, { force: true, recursive: true });
    writeFileSync(tmp, bytes, { flag: "wx" });
    renameSync(tmp, target);
    writeAtomic(this.dir, join(this.dir, attachmentMetaPath(attachment, board.id)), attachment);
    return { ref: refOf(board, card), ...this.attachments(card.id).find((a) => a.id === id)! };
  }

  /** Removes an attached file, given by its name (or a unique start of it) or its id, with its description. */
  detach(cardId: string, wanted: string) {
    const { card, board } = this.card(cardId);
    const list = this.attachmentsOf(board, card);
    const w = normalize(wanted);
    const exact = list.filter((a) => a.id === wanted.trim() || normalize(a.name) === w);
    const prefix = w ? list.filter((a) => normalize(a.name).startsWith(w)) : [];
    const found = exact.length ? exact : prefix;
    if (found.length !== 1) {
      const names = list.map((a) => `« ${a.name} » (${a.id})`).join(", ") || "aucune";
      throw new TodoomError(`Pièce jointe « ${wanted} » ${found.length ? "ambiguë" : "introuvable"}. Choix : ${names}`);
    }
    const a = found[0];
    const kept = this.keepInTrash([attachmentFilePath(a, board.id), attachmentMetaPath(a, board.id)], `${refOf(board, card) ?? card.id} : pièce jointe « ${a.name} »`);
    // The file first, then its description: a failure in between leaves a description the app shows as missing.
    for (const path of [attachmentFilePath(a, board.id), attachmentMetaPath(a, board.id)]) {
      refuseLinks(this.dir, join(this.dir, path));
      rmSync(join(this.dir, path), { force: true });
    }
    return { removed: a.name, ref: refOf(board, card), attachments: this.attachments(card.id), localTrash: kept };
  }
}

/**
 * A file to attach, opened once: what is checked (a file, its size) is what is
 * read, even if it is replaced meanwhile; never more than the limit is read.
 */
function readSource(file: string): Buffer {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (e) {
    // A folder can't be opened on Windows; elsewhere fstat says what it is.
    if ((e as NodeJS.ErrnoException).code === "EISDIR") throw new TodoomError(`Pas un fichier : ${file}`);
    throw new TodoomError(`Fichier introuvable : ${file}`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new TodoomError(`Pas un fichier : ${file}`);
    const tooBig = (size: number) => new TodoomError(`Fichier trop gros (${(size / 1024 / 1024).toFixed(1)} Mo, 10 Mo au plus) : ${file}`);
    if (info.size > MAX_ATTACHMENT_BYTES) throw tooBig(info.size);
    // One byte more than allowed: a file that grew since is still refused.
    const buffer = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1);
    let length = 0;
    for (let n; length < buffer.length && (n = readSync(fd, buffer, length, buffer.length - length, null)) > 0; ) length += n;
    if (length > MAX_ATTACHMENT_BYTES) throw tooBig(length);
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

/** The app's rule for a stored file name (data.rs, is_attachment_name): <id>-<plain name>, never .json. */
const isAttachmentFile = (f: string) =>
  f.length <= 160 && /^[A-Za-z0-9_-]{1,128}-[A-Za-z0-9._-]+$/.test(f) && !f.startsWith(".") && !f.includes("..") && !f.toLowerCase().endsWith(".json");

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  zip: "application/zip",
};

/** The media type of a file from its extension, as a browser would give it; unknown: application/octet-stream. */
const mediaType = (name: string) => MEDIA_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** One of the app's card colors (any case), or null: the priority's color. */
function cardColorOf(color: string | null): string | null {
  if (color === null) return null;
  const c = color.trim().toLowerCase();
  if (!CARD_COLORS.includes(c)) throw new TodoomError(`Couleur de carte invalide : ${color}. Choix : ${CARD_COLORS.join(", ")}, ou aucune`);
  return c;
}

/** How far the parts of a card are, from its links as get_card gives them (as partProgress in the app). */
function partCount(links: ({ type: string; finished?: boolean; column?: string | null; missing?: boolean } & Record<string, unknown>)[]) {
  const parts = links.filter((l) => l.type === "hasPart" && !l.missing && (l.finished || !l.closed));
  return { done: parts.filter((l) => l.finished).length, total: parts.length };
}

/** A card can't be part of itself, even through others (TOD-266). */
const partCycle = (a: { card: Card; board: Board }, b: { card: Card; board: Board }) =>
  new TodoomError(`Lien refusé : ${refOf(a.board, a.card) ?? a.card.id} et ${refOf(b.board, b.card) ?? b.card.id} feraient partie l'une de l'autre (directement ou par d'autres cartes)`);

const LINK_NAMES: Record<string, LinkType> = {
  "depends-on": "dependsOn",
  blocks: "blocks",
  "duplicate-of": "duplicateOf",
  "duplicated-by": "duplicatedBy",
  "relates-to": "relatesTo",
  "part-of": "partOf",
  "has-part": "hasPart",
};

/** A link type from its command name (depends-on…) or its stored name (dependsOn…). */
export function linkType(name: string): LinkType {
  const kind = LINK_NAMES[name.toLowerCase()] ?? (isLinkType(name) ? name : undefined);
  if (!kind) throw new TodoomError(`Type de lien inconnu : ${name}. Choix : ${Object.keys(LINK_NAMES).join(", ")}`);
  return kind;
}

/** The merge request once the changes are applied: a new address keeps the state, or starts open. */
function mergeRequestAfter(current: MergeRequest | null, changes: CardChanges): MergeRequest | null {
  if (changes.mrState !== undefined && !MR_STATES.includes(changes.mrState as MergeRequestState)) {
    throw new TodoomError(`État de merge request inconnu : ${changes.mrState}. Choix : ${MR_STATES.join(", ")}`);
  }
  const state = changes.mrState as MergeRequestState | undefined;
  if (changes.mrUrl === null) return null;
  if (changes.mrUrl !== undefined) {
    const url = webUrl(changes.mrUrl);
    if (!url) throw new TodoomError(`Adresse de merge request invalide : ${changes.mrUrl} (https://… attendu)`);
    return { url, state: state ?? current?.state ?? "open" };
  }
  if (state) {
    if (!current) throw new TodoomError("La carte n'a pas de merge request : donne aussi son adresse");
    return { ...current, state };
  }
  return current;
}

function joinParagraphs(text: string, extra: string): string {
  const head = text.replace(/\s+$/, "");
  return head ? `${head}\n\n${extra.trim()}` : extra.trim();
}

/** A branch name to record: null when it is empty, refused when it couldn't go on a command line as it is (TOD-233). */
function branchOf(name: string | null): string | null {
  if (!name?.trim()) return null;
  const safe = safeBranch(name);
  if (!safe) throw new TodoomError("Nom de branche refusé : lettres, chiffres, « _ », « . », « / » et « - » seulement, sans tiret au début ni « .. », 255 caractères au plus.");
  return safe;
}

/** « month » → { every: "month" }; null or « never » stops the routine. */
function repeatOf(wanted: string | null): Card["repeat"] {
  if (wanted === null || /^(never|jamais|none|aucune?)$/i.test(wanted.trim())) return null;
  const every = wanted.trim().toLowerCase() as Repeat["every"];
  if (!REPEATS.includes(every)) throw new TodoomError(`Répétition inconnue : ${wanted} (day, week, month, ou never)`);
  return { every };
}
