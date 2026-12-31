// Reading across cards and boards: search, waiting for a change, the next card, activity, dependencies, due dates and figures.
import { existsSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { page } from "../page";
import { join } from "node:path";
import type { AppSettings, Board, Card, CardComment, HistoryEvent } from "../../src/types";
import { isId, historyProblem } from "../../src/lib/validate";
import { blocksNoMore, takeColumn } from "../../src/lib/links";
import { refOf } from "../../src/lib/shortid";
import { claimLabel, sameClaimant } from "../../src/lib/claim";
import { dependencyGraph } from "../../src/lib/depGraph";
import { ACTIVITY_KINDS, activityItems, filterActivity, periodRange, PERIODS, staleClaims, staleLimits, writerLabel, writersOf, type ActivityKind, type Period } from "../../src/lib/activityFeed";
import { agenda, dueCards, type DueCard } from "../../src/lib/calendar";
import { claimsByAuthor, percent, type Claimed, type Share } from "../../src/lib/rework";
import { boardMetrics, columnAverages, combined, mean, median, oldest, type OpenCard } from "../../src/lib/metrics";
import { toISODate } from "../../src/lib/utils";
import { TodoomError, listed, normalize, writtenFor } from "./base";
import { CardStore } from "./cards";

/** What a search keeps besides the text; names match by their start, case and accents ignored. */
export interface SearchFilters {
  /** The archived cards instead of the others. */
  archived?: boolean;
  /** The archived cards with the others (TOD-327). */
  withArchived?: boolean;
  /** This board only. */
  board?: string;
  label?: string;
  priority?: string;
  column?: string;
  claimedBy?: string;
  /** Changed at or after this date or instant. */
  since?: string;
}

/** A card a wait for a change gives, and what happened to it. */
type Change = { card: Card; change: "created" | "updated" | "removed" | "commented" };

/** The longest a wait for a change lasts, and how often the folder is looked at: Drive is not to be hammered. */
export const MAX_WAIT_SECONDS = 3600;
const WATCH_EVERY_MS = 5000;
/** The same when the system tells what moves: only in case it missed something. */
const SWEEP_EVERY_MS = 30_000;
/** A write touches several files (the card, its history): read once they are all there. */
const SETTLE_MS = 200;

/**
 * Follows a folder through the system, where it can: `moved` ends when something moved in
 * it, after `ms`, or when `signal` stops it. Where it can't (an old Linux, some network
 * drives), it is only the wait, and `watching` says so.
 */
export function watchFolder(dir: string) {
  let wake = () => {};
  let touched = false;
  const state = {
    watching: false,
    async moved(ms: number, signal?: AbortSignal) {
      if (signal?.aborted) return;
      if (!touched) {
        await new Promise<void>((done) => {
          const stop = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            done();
          };
          const timer = setTimeout(stop, ms);
          wake = stop;
          signal?.addEventListener("abort", stop, { once: true });
        });
      }
      if (touched && !signal?.aborted) await new Promise((done) => setTimeout(done, Math.min(SETTLE_MS, ms)));
      touched = false;
    },
    close() {
      watcher?.close();
    },
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(dir, { recursive: true }, () => {
      touched = true;
      wake();
    });
    state.watching = true;
    // The folder gone, or the drive: back to looking every few seconds.
    watcher.on("error", () => (state.watching = false));
  } catch {
    /* not here: the wait alone */
  }
  return state;
}

function instant(value: string): number {
  const at = Date.parse(value);
  if (Number.isNaN(at)) throw new TodoomError(`Date invalide : ${value} (AAAA-MM-JJ, ou une date ISO)`);
  return at;
}

/** Reading across cards and boards: search, waiting for a change, the next card, activity, dependencies, due dates and figures. */
export abstract class ReadingStore extends CardStore {
  /**
   * The cards of every board (not in the trash) holding the text in their title,
   * description, checklist or comments, and passing the filters; each board in
   * its order (TOD-70, TOD-164). `foundIn` says where the text was first met.
   */
  search(text: string, opts: SearchFilters = {}) {
    if (opts.board && this.board(opts.board).archivedAt) throw new TodoomError(`Le tableau « ${this.board(opts.board).name} » est dans la corbeille`);
    const q = normalize(text);
    const filtered = [opts.label, opts.priority, opts.column, opts.claimedBy, opts.since].some(Boolean);
    if (!q && !filtered) throw new TodoomError("Recherche vide");
    const since = opts.since ? instant(opts.since) : undefined;
    const starts = (value: string | null | undefined, wanted: string) => !!value && normalize(value).startsWith(normalize(wanted));
    const commentsOf = new Map<string, Map<string, unknown[]>>();
    const where = (card: Card, board: Board) => {
      const has = (value: string) => normalize(value).includes(q);
      if (has(card.title)) return "title";
      if (has(card.description)) return "description";
      if (card.checklist.some((i) => has(i.text))) return "checklist";
      // Read last: one file per comment. An archived card may be filed away, with its comments (TOD-122).
      if (!commentsOf.has(board.id)) commentsOf.set(board.id, this.followersOf(board, "comments"));
      const files = commentsOf.get(board.id)!.get(card.id);
      const comments = files ? this.commentsIn(files) : card.archivedAt ? this.comments(board, card.id, true) : [];
      return comments.some((c) => has(c.text)) ? "comment" : undefined;
    };
    return (opts.board ? [this.board(opts.board)] : this.boards()).flatMap((board) =>
      [...(opts.archived ? [] : this.cards(board).filter((c) => !c.archivedAt)), ...(opts.archived || opts.withArchived ? this.archivedCards(board) : [])]
        .flatMap((card) => {
          const found = { ...this.summary(card, board), state: this.stateOf(card, board) };
          if (opts.label && !found.labels.some((l) => starts(l, opts.label!))) return [];
          if (opts.priority && !starts(found.priority, opts.priority)) return [];
          if (opts.column && !starts(found.column, opts.column)) return [];
          if (opts.claimedBy && !(found.claimedBy && normalize(found.claimedBy).includes(normalize(opts.claimedBy)))) return [];
          if (since !== undefined && !(Date.parse(card.updatedAt) >= since)) return [];
          if (!q) return [found];
          const foundIn = where(card, board);
          return foundIn ? [{ ...found, foundIn }] : [];
        }),
    );
  }

  /** The card and comment files of a board with their dates: cheap to take, and enough to know something moved. */
  protected fileStamps(board: Board): { cards: string; comments: Map<string, string> } {
    const stamps = (dir: string) => {
      if (!existsSync(dir)) return [];
      return readdirSync(dir).sort().flatMap((name) => {
        try {
          const s = statSync(join(dir, name));
          return [{ name, mtime: s.mtimeMs, size: s.size }];
        } catch {
          return []; // gone meanwhile
        }
      });
    };
    const text = (list: ReturnType<typeof stamps>) => list.map((f) => `${f.name}:${f.mtime}:${f.size}`).join("|");
    const comments = new Map<string, string>();
    const root = join(this.boardDir(board.id), "comments");
    for (const id of existsSync(root) ? readdirSync(root) : []) {
      if (isId(id)) comments.set(id, text(stamps(join(root, id))));
    }
    return { cards: text(stamps(join(this.boardDir(board.id), "cards"))), comments };
  }

  /**
   * Waits until a card of the board is made, changed, removed or commented, at
   * most `timeoutSeconds` (TOD-164). With `since` (the `at` of the last answer),
   * what changed meanwhile is given at once. Read only: no lock is held.
   */
  async waitForChange(boardName: string, opts: { timeoutSeconds: number; since?: string; signal?: AbortSignal; everyMs?: number }) {
    const board = this.board(boardName);
    if (!(opts.timeoutSeconds >= 1 && opts.timeoutSeconds <= MAX_WAIT_SECONDS)) throw new TodoomError(`Délai : de 1 à ${MAX_WAIT_SECONDS} secondes`);
    // Told by the system as soon as a file moves, the folder is read again only now and then (TOD-249).
    const folder = watchFolder(this.boardDir(board.id));
    try {
      return await this.changeIn(board, folder, opts);
    } finally {
      folder.close();
    }
  }

  protected async changeIn(board: Board, folder: ReturnType<typeof watchFolder>, opts: { timeoutSeconds: number; since?: string; signal?: AbortSignal; everyMs?: number }) {
    const since = opts.since ? instant(opts.since) : undefined;
    const end = Date.now() + opts.timeoutSeconds * 1000;
    let at = new Date().toISOString();
    let stamps = this.fileStamps(board);
    const read = () => new Map(this.cards(board).map((c) => [c.id, c]));
    let cards = read();
    const answer = (found: Change[]) => {
      const now = this.boards(true).find((b) => b.id === board.id) ?? board;
      return { at, timedOut: !found.length, changes: found.map((f) => ({ change: f.change, ...this.summary(f.card, now) })) };
    };

    if (since !== undefined) {
      const missed = [...cards.values()].flatMap((card): Change[] => {
        if (Date.parse(card.updatedAt) > since) return [{ card, change: Date.parse(card.createdAt) > since ? "created" : "updated" }];
        const commented = this.comments(board, card.id).some((c) => Date.parse(c.editedAt ?? c.createdAt) > since);
        return commented ? [{ card, change: "commented" }] : [];
      });
      if (missed.length) return answer(missed);
    }

    while (Date.now() < end && !opts.signal?.aborted) {
      await folder.moved(Math.min(opts.everyMs ?? (folder.watching ? SWEEP_EVERY_MS : WATCH_EVERY_MS), Math.max(0, end - Date.now())), opts.signal);
      at = new Date().toISOString();
      const next = this.fileStamps(board);
      const commented = [...next.comments].filter(([id, stamp]) => stamps.comments.get(id) !== stamp).map(([id]) => id);
      if (next.cards === stamps.cards && !commented.length) continue;
      stamps = next;
      const fresh = read();
      const found = [
        ...[...fresh.values()].flatMap((card): Change[] => {
          const old = cards.get(card.id);
          if (!old) return [{ card, change: "created" }];
          if (old.updatedAt !== card.updatedAt) return [{ card, change: "updated" }];
          return commented.includes(card.id) ? [{ card, change: "commented" }] : [];
        }),
        ...[...cards.values()].filter((c) => !fresh.has(c.id)).map((card): Change => ({ card, change: "removed" })),
      ];
      cards = fresh;
      // A file touched without anything changing (a sync) is not a change.
      if (found.length) return answer(found);
    }
    return answer([]);
  }

  /**
   * The cards taken by this computer, on every board (TOD-70): to pick up work
   * left off. With a conversation, only those it took; else all of this computer's.
   */
  mine(opts: { conversation?: string } = {}) {
    const me = { ...this.who.author, ...(opts.conversation ? { conversation: opts.conversation } : {}) };
    const mine = (c: Card) => !!c.claimedBy && (opts.conversation ? sameClaimant(c.claimedBy, me) : c.claimedBy.host === me.host);
    return this.boards().flatMap((board) => this.cards(board).filter((c) => !c.archivedAt && mine(c)).map((c) => this.summary(c, board)));
  }

  /**
   * The card to take on a board (TOD-70): the first one of « À faire » (or the
   * column given) in the order the app shows it, nobody holds, and that depends
   * on no card still unfinished. Null when there is none.
   */
  next(boardName: string, opts: { column?: string } = {}) {
    const board = this.board(boardName);
    const column = opts.column ? this.column(board, opts.column) : takeColumn(board.columns);
    if (!column) throw new TodoomError(`Le tableau « ${board.name} » n'a pas de colonne « À faire » (ni de rôle « à faire » choisi) : donne la colonne (--column, ou column).`);
    // A dependency counts wherever it is, even outside the board an agent is limited to: only its state is read.
    const everywhere = this.allBoards(true);
    const blocked = (card: Card) =>
      card.links.some((l) => {
        if (l.type !== "dependsOn") return false;
        try {
          const other = this.card(l.cardId, everywhere);
          return !blocksNoMore(other.card, other.board);
        } catch {
          return false; // a card gone blocks nothing
        }
      });
    const card = this.cards(board).find((c) => c.columnId === column.id && listed(c) && !c.claimedBy && !blocked(c));
    return card ? this.detail(card, board) : null;
  }

  /** A card named for a reader: its short id (its id when it has none), board and title. */
  protected named(card: Card, board: Board) {
    return { ref: refOf(board, card) ?? card.id, board: board.name, title: card.title };
  }

  /** A card's history, one list per writer (computer and tool), as the app reads it. */
  protected historyByWriter(files: unknown[]): Record<string, HistoryEvent[]> {
    const out: Record<string, HistoryEvent[]> = {};
    for (const raw of files) {
      if (historyProblem(raw)) continue;
      const file = raw as { writer: string; events: HistoryEvent[] };
      out[file.writer] = [...(out[file.writer] ?? []), ...file.events];
    }
    return out;
  }

  /** Every card, history and comment of the boards given: what the app's pages read. */
  protected everything(boards: Board[], since = 0) {
    const cards: Record<string, Card[]> = {};
    const history: Record<string, Record<string, HistoryEvent[]>> = {};
    const comments: Record<string, CardComment[]> = {};
    for (const board of boards) {
      cards[board.id] = this.cards(board);
      // A card someone holds: since when nothing was written on it needs all it has.
      const held = new Set(cards[board.id].filter((c) => c.claimedBy).map((c) => c.id));
      for (const [id, files] of this.followersOf(board, "history", since, held)) history[id] = this.historyByWriter(files);
      for (const [id, files] of this.followersOf(board, "comments", since, held)) comments[id] = this.commentsIn(files);
    }
    return { cards, history, comments };
  }

  /**
   * The « Activité » page (TOD-101): what every computer, agent and conversation
   * did over the period, newest first, with activityFeed.ts as in the app; and
   * the cards held with nothing written on them for 24 hours (whatever the period).
   */
  activity(opts: { period?: string; board?: string; who?: string; kind?: string; limit?: number; cursor?: string } = {}) {
    const period = (opts.period ?? "today") as Period;
    if (!PERIODS.includes(period)) throw new TodoomError(`Période inconnue : ${opts.period}. Choix : ${PERIODS.join(", ")}`);
    if (opts.kind !== undefined && !ACTIVITY_KINDS.includes(opts.kind as ActivityKind)) throw new TodoomError(`Type inconnu : ${opts.kind}. Choix : ${ACTIVITY_KINDS.join(", ")}`);
    const limit = opts.limit ?? 200;
    if (!Number.isInteger(limit) || limit < 1) throw new TodoomError(`Limite : un nombre entier au moins égal à 1, pas ${opts.limit}`);
    const boards = this.boards();
    const only = opts.board ? this.board(opts.board) : undefined;
    const { since, until } = periodRange(period);
    const { cards, history, comments } = this.everything(boards, writtenFor(since));
    const who = opts.who ? normalize(opts.who) : "";
    const items = filterActivity(activityItems(boards, cards, history, comments, since, until), { board: only?.id, kind: opts.kind as ActivityKind | undefined }).filter(
      (i) => !who || normalize(writerLabel(i.by)).includes(who),
    );
    const shown = page(items, (i) => `${i.at} ${i.card.id} ${i.kind} ${i.event?.field ?? i.comment?.id ?? ""}`, limit, opts.cursor);
    if (!shown) throw new TodoomError(`Curseur invalide : ${opts.cursor}`);
    return {
      period,
      since,
      until,
      total: items.length,
      ...(shown.remaining ? { remaining: shown.remaining, nextCursor: shown.nextCursor } : {}),
      writers: writersOf(items).map(({ label, count }) => ({ who: label, count })),
      items: shown.items.map((i) => ({
        at: i.at,
        who: writerLabel(i.by),
        ...(i.tool ? { tool: i.tool } : {}),
        kind: i.kind,
        ...this.named(i.card, i.board),
        ...(i.event ? { field: i.event.field, from: i.event.from ?? null, to: i.event.to ?? null } : {}),
        ...(i.comment ? { comment: i.comment.text } : {}),
      })),
      staleClaims: staleClaims(boards, cards, history, comments, Date.now(), staleLimits(this.settings().settings as Pick<AppSettings, "claimHours" | "claimTodoHours">))
        .filter((s) => !only || s.board.id === only.id)
        .map((s) => ({ ...this.named(s.card, s.board), claimedBy: claimLabel(s.card.claimedBy!), quietSince: s.since })),
    };
  }

  /**
   * The « ⇢ Dépendances » view of a board (TOD-101), with depGraph.ts as in the
   * app: its cards that wait on or block another (and the cards of other boards
   * they are linked to), the ones ready to take, what each unblocks, the longest
   * chain still to do, and the cycles.
   */
  graph(wanted: string) {
    const board = this.board(wanted);
    const index = new Map(this.boards().flatMap((b) => this.cards(b).map((card) => [card.id, { card, board: b }] as const)));
    const g = dependencyGraph(board, index);
    const ref = (id: string) => {
      const found = index.get(id);
      return found ? (refOf(found.board, found.card) ?? id) : id;
    };
    const nodes = g.nodes.map((n) => ({
      ...this.named(n.card, n.board),
      column: n.board.columns.find((c) => c.id === n.card.columnId)?.name ?? null,
      state: n.state,
      layer: n.layer,
      ready: n.ready,
      unblocks: n.unblocks,
      inCycle: n.inCycle,
      outside: n.outside,
    }));
    return {
      board: board.name,
      ready: nodes.filter((n) => n.ready && !n.outside).sort((a, b) => b.unblocks - a.unblocks).map((n) => n.ref),
      nodes,
      edges: g.edges.map((e) => ({ from: ref(e.from), to: ref(e.to) })),
      longestChain: g.longestChain.map(ref),
      cycles: g.cycles.map((c) => c.map(ref)),
    };
  }

  /**
   * The calendar's « today » list (TOD-101), with calendar.ts as in the app: open
   * cards with a due date, late, due today, and due in the next `days` days.
   */
  due(opts: { days?: number; board?: string } = {}) {
    const days = opts.days ?? 7;
    if (!Number.isInteger(days) || days < 0) throw new TodoomError(`Jours : un nombre entier positif ou nul, pas ${opts.days}`);
    const boards = opts.board ? [this.board(opts.board)] : this.boards();
    const today = toISODate(new Date());
    const list = agenda(
      dueCards(boards, Object.fromEntries(boards.map((b) => [b.id, this.cards(b)]))),
      today,
      days,
    );
    const shown = (d: DueCard) => ({
      ...this.named(d.card, d.board),
      due: d.due,
      column: d.board.columns.find((c) => c.id === d.card.columnId)?.name ?? null,
      claimedBy: d.card.claimedBy ? claimLabel(d.card.claimedBy) : null,
    });
    return { today, days, overdue: list.overdue.map(shown), dueToday: list.today.map(shown), soon: list.soon.map(shown) };
  }

  /**
   * The metrics page (TOD-101), with metrics.ts as in the app, for one board or
   * every board: cards by column, open and late, finished per week (8 weeks),
   * start-to-finish time, average time in each column, the oldest open cards.
   * Durations are in days.
   */
  metrics(wanted: string) {
    return this.figures([this.board(wanted)]).perBoard[0];
  }

  /** The metrics of every board, and their total. */
  allMetrics() {
    const { all, perBoard, cycle, oldestOf, rework } = this.figures(this.boards());
    const sum = combined(all);
    return {
      total: { ...rework(sum, sum.claims), open: sum.open, overdue: sum.overdue, finishedPerWeek: sum.weekly, cycleTime: cycle(sum.cycleTimes), oldestOpen: oldestOf(sum.openCards) },
      boards: perBoard,
    };
  }

  protected figures(boards: Board[]) {
    const days = (ms: number | null) => (ms === null ? null : Math.round(ms / 8_640_000) / 10);
    const cycle = (times: number[]) => ({ finished: times.length, meanDays: days(mean(times)), medianDays: days(median(times)) });
    const hours = (ms: number | null) => (ms === null ? null : Math.round(ms / 360_000) / 10);
    const rework = (share: Share, claims: Claimed[]) => ({
      review: { cards: share.reviewed, sentBack: share.returned, percent: percent(share) },
      claims: { ended: claims.length, medianHours: hours(median(claims.map((c) => c.ms))), byAuthor: claimsByAuthor(claims).map((a) => ({ by: a.by, ended: a.times.length, medianHours: hours(median(a.times)) })) },
    });
    const oldestOf = (open: OpenCard[]) => oldest(open).map((o) => ({ ...this.named(o.card, o.board), since: o.since }));
    const all = boards.map((board) => {
      const cards = this.cards(board);
      const history = new Map([...this.followersOf(board, "history")].map(([id, files]) => [id, this.eventsIn(files)]));
      return boardMetrics(board, cards, (id) => history.get(id) ?? []);
    });
    const perBoard = all.map((m) => ({
      board: m.board.name,
      byColumn: m.byColumn.map((c) => ({ column: c.column.name, cards: c.count })),
      open: m.open,
      overdue: m.overdue,
      finishedPerWeek: m.weekly,
      cycleTime: cycle(m.cycleTimes),
      timeInColumn: columnAverages(m.board, m.columnTime).map((c) => ({ column: c.column, meanDays: days(c.ms), cards: c.cards })),
      oldestOpen: oldestOf(m.openCards),
      ...rework(m.rework, m.rework.claims),
      sentBackByLabel: m.rework.byLabel.map((l) => ({ label: l.label.name, cards: l.reviewed, sentBack: l.returned })),
    }));
    return { all, perBoard, cycle, oldestOf, rework };
  }
}

