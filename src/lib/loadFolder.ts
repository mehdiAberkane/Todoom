// Turns the files of the data folder into what Todoom shows: the one set of rules
// the app and `todoom doctor` judge them by (TOD-162). No React, no browser.
import type { AgentStatus, AppSettings, Attachment, Board, Card, CardComment, FileEntry, HistoryEvent, Presence } from "../types";
import { safeBranch } from "./dev";
import { now, validDue } from "./utils";
import { cardFileId, isBoardFile, isConflictCopy, isNewerFile, mainFileOf } from "./conflicts";
import { withImage } from "./background";
import { isBackgroundFile } from "./dataPaths";
import { agentProblem, attachmentProblem, backgroundProblem, boardInfoProblem, boardProblem, cardProblem, commentProblem, historyProblem, settingsProblem, type IssueReason } from "./validate";
import { t } from "./i18n";
import type { BoardInfo } from "./boardInfo";
import { sameFields, sameItems, sameRecord } from "./same";

/** A file of the data folder that couldn't be loaded, and why. */
export interface FileIssue {
  path: string;
  reason: IssueReason;
}

export interface Data {
  boards: Board[];
  cards: Record<string, Card[]>;
  presence: Presence[];
  settings: AppSettings;
  issues: FileIssue[];
  /** Comments by card id, oldest first. */
  comments: Record<string, CardComment[]>;
  /** History by card id, then by writer (a computer or a tool). */
  history: Record<string, Record<string, HistoryEvent[]>>;
  /** Agents watching each board, by board id. */
  agents: Record<string, AgentStatus[]>;
  /** Attached files by card id, oldest first. */
  attachments: Record<string, Attachment[]>;
  /** Each board's project sheet (TOD-127), by board id; none for a board without one. */
  info: Record<string, BoardInfo>;
  /** Cards Drive left several files of (TOD-151). */
  conflicts: CardConflict[];
}

export interface CardConflict {
  /** « boards/<b>/cards/<id>.json » (or board.json, info.json, settings.json: TOD-227), which must hold the newest version. */
  main: string;
  /** That version, when a copy holds it; null when `main` already does. */
  content: string | null;
  /** The other files, to put away once `main` is right. */
  copies: string[];
}

export const DEFAULT_SETTINGS: AppSettings = { background: null, backgroundDim: 0.45, language: null, updatedAt: "" };

// Fields this version doesn't know (written by a newer one, or a script) are kept as they are,
// so saving the item doesn't erase them.
function normalizeBoard(raw: Partial<Board>): Board {
  return {
    ...raw,
    id: raw.id!,
    name: raw.name ?? t("board.untitled"),
    ...(raw.key ? { key: raw.key } : {}),
    ...(raw.description ? { description: raw.description } : {}),
    columns: raw.columns ?? [],
    labels: raw.labels ?? [],
    ...(raw.priorities ? { priorities: raw.priorities } : {}),
    ...(typeof raw.order === "number" ? { order: raw.order } : {}),
    archivedAt: raw.archivedAt ?? null,
    createdAt: raw.createdAt ?? now(),
    updatedAt: raw.updatedAt ?? "",
  };
}

/** Boards without an order (older files) come last, oldest first. */
export function sortBoards(boards: Board[]): Board[] {
  return [...boards].sort(
    (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.createdAt.localeCompare(b.createdAt),
  );
}

function normalizeCard(raw: Partial<Card>, boardId: string): Card {
  return {
    ...raw,
    id: raw.id!,
    ...(typeof raw.number === "number" ? { number: raw.number } : {}),
    boardId,
    columnId: raw.columnId ?? "",
    order: typeof raw.order === "number" ? raw.order : 0,
    title: raw.title ?? "",
    description: raw.description ?? "",
    labels: raw.labels ?? [],
    priority: raw.priority ?? null,
    due: validDue(raw.due),
    checklist: raw.checklist ?? [],
    // Kept whatever their type: one from a newer version is ignored where links count, not lost.
    links: raw.links ?? [],
    branch: safeBranch(raw.branch),
    mergeRequest: raw.mergeRequest ?? null,
    claimedBy: raw.claimedBy ?? null,
    archivedAt: raw.archivedAt ?? null,
    createdAt: raw.createdAt ?? now(),
    updatedAt: raw.updatedAt ?? "",
  };
}

type Kind = "board" | "card" | "settings" | "presence" | "comment" | "history" | "agent" | "attachment" | "info" | "background";

/** Which kind of Todoom file a path is, or null for files Todoom doesn't own. */
export function kindOf(parts: string[]): Kind | null {
  if (parts[0] === ".presence") return "presence";
  // Also matches Drive conflict copies such as "settings (1).json" or "board (1).json".
  if (parts.length === 1 && parts[0].startsWith("settings")) return "settings";
  if (parts.length === 1 && isBackgroundFile(parts[0])) return "background";
  if (parts[0] !== "boards") return null;
  if (parts.length === 3 && parts[2].startsWith("board")) return "board";
  // The project sheet, and its Drive conflict copies (« info (1).json »).
  if (parts.length === 3 && parts[2].startsWith("info")) return "info";
  if (parts.length === 4 && parts[2] === "cards") return "card";
  if (parts.length === 4 && parts[2] === "agents") return "agent";
  if (parts.length === 5 && parts[2] === "comments") return "comment";
  if (parts.length === 5 && parts[2] === "history") return "history";
  if (parts.length === 5 && parts[2] === "attachments" && parts[4].endsWith(".json")) return "attachment";
  return null;
}

/**
 * What was read last, by path: a file with the same content gives the same object, so a
 * change to one card doesn't check and redraw all the others (TOD-158, TOD-247 for the
 * comments, history, attachments, sheets and settings). They are never changed in place.
 * The heartbeats aren't kept: they change every minute.
 */
const lastRead = new Map<string, { content: string; value: unknown }>();

/** Forgets what was read of the files the folder no longer has: `files` is all of it. */
export function forgetMissing(files: readonly FileEntry[]): void {
  const there = new Set(files.map((f) => f.path));
  for (const path of lastRead.keys()) if (!there.has(path)) lastRead.delete(path);
}

/** How many files are kept, for the tests. */
export const keptFiles = () => lastRead.size;

/**
 * `next` with the lists and groups of `prev` wherever they hold the very same things:
 * after a change to one card, what the screen computes from the others isn't done again
 * (TOD-247).
 */
export function keepSame(prev: Data, next: Data): Data {
  return {
    ...next,
    boards: sameItems(prev.boards, next.boards),
    cards: sameRecord(prev.cards, next.cards, sameItems),
    comments: sameRecord(prev.comments, next.comments, sameItems),
    history: sameRecord(prev.history, next.history, sameRecord),
    attachments: sameRecord(prev.attachments, next.attachments, sameItems),
    info: sameRecord(prev.info, next.info),
    settings: sameFields(prev.settings, next.settings),
  };
}

/**
 * Turns the folder listing into app state. Drive conflict copies such as
 * "board (1).json" carry the same id, so the most recently updated one wins.
 * Files that can't be used are listed in `issues` rather than dropped silently.
 */
export function parse(files: FileEntry[], pending: string[] = [], tooBig: { path: string; size: number }[] = [], notUtf8: string[] = []): Data {
  // Boards whose file Google Drive is still downloading: their cards wait silently.
  const boardPending = new Set(pending.filter((p) => /^boards\/[^/]+\/board\.json$/.test(p)).map((p) => p.split("/")[1]));
  const boards = new Map<string, Board>();
  const cards = new Map<string, { card: Card; path: string }>();
  const filesOfCard = new Map<string, { name: string; path: string; content: string; updatedAt: string }[]>();
  const presence: Presence[] = [];
  const issues: FileIssue[] = [];
  // Too big to be read (see MAX_DATA_FILE_BYTES): listed as ignored, never overwritten.
  for (const big of tooBig) issues.push({ path: big.path, reason: { code: "too_big", size: big.size } });
  // Not UTF-8 text (saved as ANSI by a script): ignored, no longer pending for ever (TOD-219).
  for (const path of notUtf8) issues.push({ path, reason: { code: "not_utf8" } });
  let settings = DEFAULT_SETTINGS;
  const images = new Map<string, string>();
  const comments = new Map<string, CardComment>();
  // Indexed by ids read from the files: no prototype, so an id such as
  // « __proto__ » or « constructor » is a key like any other.
  const history: Data["history"] = Object.create(null);
  const agents: Data["agents"] = Object.create(null);
  const attachments = new Map<string, Attachment>();
  const info: Data["info"] = Object.create(null);

  // board.json, info.json and settings.json with their Drive conflict copies (TOD-227): the
  // one updated last wins, by the cards' rule; the app then writes it in the main file and
  // puts the copies away, as for a card.
  type WholeFile = { path: string; content: string; updatedAt?: string; name: string };
  const wholeFiles = new Map<string, WholeFile[]>();
  const wins = (file: { path: string; content: string }, updatedAt: unknown) => {
    const main = mainFileOf(file.path);
    const found: WholeFile = { path: file.path, content: file.content, updatedAt: typeof updatedAt === "string" ? updatedAt : undefined, name: file.path.split("/").pop()! };
    const list = wholeFiles.get(main) ?? wholeFiles.set(main, []).get(main)!;
    const best = list.reduce<WholeFile | null>((a, b) => (!a || isNewerFile(b, a) ? b : a), null);
    list.push(found);
    return !best || isNewerFile(found, best);
  };
  for (const file of files) {
    const parts = file.path.split("/");
    const kind = kindOf(parts);
    if (!kind) continue;
    const known = lastRead.get(file.path);
    const same = known?.content === file.content ? known.value : undefined;
    let raw;
    try {
      raw = same ?? JSON.parse(file.content);
    } catch {
      // Heartbeats are rewritten every minute; a half-synced one isn't worth a warning.
      if (kind !== "presence") issues.push({ path: file.path, reason: { code: "invalid_json" } });
      continue;
    }
    if (kind === "presence") {
      if (raw?.host && raw?.at) presence.push(raw);
      continue;
    }
    const why = same
      ? null
      : kind === "card"
        ? cardProblem(raw)
        : kind === "board"
          ? boardProblem(raw)
          : kind === "comment"
            ? commentProblem(raw)
            : kind === "history"
              ? historyProblem(raw)
              : kind === "agent"
                ? agentProblem(raw)
                : kind === "attachment"
                  ? attachmentProblem(raw)
                  : kind === "info"
                    ? (boardInfoProblem(raw) ?? (raw.boardId !== parts[1] ? { code: "bad_field" as const, field: "boardId" } : null))
                    : kind === "background"
                      ? backgroundProblem(raw)
                      : settingsProblem(raw);
    if (why) {
      issues.push({ path: file.path, reason: why });
      continue;
    }
    if (!same && kind !== "card" && kind !== "board" && kind !== "agent") {
      lastRead.set(file.path, { content: file.content, value: kind === "settings" ? { ...DEFAULT_SETTINGS, ...raw } : raw });
    }
    if (kind === "background") {
      images.set(file.path, raw.image);
      continue;
    }
    if (kind === "comment") {
      // A Drive conflict copy of a comment is the same comment.
      comments.set(raw.id, raw as CardComment);
      continue;
    }
    if (kind === "attachment") {
      attachments.set(raw.id, raw as Attachment);
      continue;
    }
    if (kind === "info") {
      // A Drive conflict copy of the sheet: the one written last wins, and is settled (TOD-227).
      const sheet = raw as BoardInfo;
      if (wins(file, sheet.updatedAt)) info[sheet.boardId] = sheet;
      continue;
    }
    if (kind === "agent") {
      // Several agents, one file each; a Drive conflict copy is the same agent: keep the freshest.
      const list = (agents[parts[1]] ??= []);
      const status = raw as AgentStatus;
      const same = list.findIndex((a) => a.host === status.host && a.agent === status.agent);
      if (same < 0) list.push(status);
      else if (status.heartbeat > list[same].heartbeat) list[same] = status;
      continue;
    }
    if (kind === "history") {
      const file = raw as { cardId: string; writer: string; events?: HistoryEvent[] };
      const events = file.events ?? [];
      const forCard = (history[file.cardId] ??= Object.create(null) as Record<string, HistoryEvent[]>);
      // A conflict copy of a writer's file: keep the longer one, history only grows.
      if ((forCard[file.writer]?.length ?? -1) < events.length) forCard[file.writer] = events;
      continue;
    }
    if (kind === "settings") {
      if (file.path !== "settings.json" && !isConflictCopy(file.path)) continue;
      const s = lastRead.get(file.path)!.value as AppSettings;
      if (wins(file, raw.updatedAt)) settings = s;
    } else if (kind === "board") {
      // Only board.json and its conflict copies, in the folder of that very board.
      if (!isBoardFile(parts[2]) || raw.id !== parts[1]) {
        issues.push({ path: file.path, reason: { code: "bad_field", field: "id" } });
        continue;
      }
      const board = (same as Board | undefined) ?? normalizeBoard(raw);
      lastRead.set(file.path, { content: file.content, value: board });
      if (wins(file, board.updatedAt)) boards.set(board.id, board);
    } else {
      // A card is a file named after it, in its own board's folder (TOD-151).
      const wrong = cardFileId(parts[3]) !== raw.id ? "id" : typeof raw.boardId === "string" && raw.boardId !== parts[1] ? "boardId" : null;
      if (wrong) {
        issues.push({ path: file.path, reason: { code: "bad_field", field: wrong } });
        continue;
      }
      const card = (same as Card | undefined) ?? normalizeCard(raw, parts[1]);
      lastRead.set(file.path, { content: file.content, value: card });
      const where = `${parts[1]}/${card.id}`;
      const found = { name: parts[3], path: file.path, content: file.content, updatedAt: card.updatedAt };
      (filesOfCard.get(where) ?? filesOfCard.set(where, []).get(where)!).push(found);
      const prev = cards.get(card.id);
      if (!prev || isNewerFile(found, { name: prev.path.split("/")[3], updatedAt: prev.card.updatedAt })) cards.set(card.id, { card, path: file.path });
    }
  }

  // A card on two boards: a move to another board cut short. The newest is shown; the
  // other is said, and the app finishes the move (TOD-223).
  const boardsOfCard = new Map<string, string[]>();
  for (const where of filesOfCard.keys()) {
    const [boardId, cardId] = where.split("/");
    (boardsOfCard.get(cardId) ?? boardsOfCard.set(cardId, []).get(cardId)!).push(boardId);
  }
  for (const [cardId, list] of boardsOfCard) {
    const shown = cards.get(cardId)?.card.boardId;
    if (list.length < 2 || !shown) continue;
    for (const boardId of list) if (boardId !== shown) issues.push({ path: `boards/${boardId}/cards/${cardId}.json`, reason: { code: "two_boards", field: shown } });
  }

  // Where Drive left several files for one card: the app merges and tidies them.
  const conflicts: CardConflict[] = [];
  for (const [where, list] of filesOfCard) {
    const [boardId, cardId] = where.split("/");
    const main = `boards/${boardId}/cards/${cardId}.json`;
    const winner = list.reduce((a, b) => (isNewerFile(b, a) ? b : a));
    const copies = list.filter((f) => f.path !== main).map((f) => f.path);
    if (copies.length) conflicts.push({ main, content: winner.path === main ? null : winner.content, copies });
  }
  for (const [main, list] of wholeFiles) {
    const copies = list.filter((f) => f.path !== main && isConflictCopy(f.path)).map((f) => f.path);
    if (!copies.length) continue;
    const winner = list.reduce((a, b) => (isNewerFile(b, a) ? b : a));
    conflicts.push({ main, content: winner.path === main ? null : winner.content, copies });
  }

  const byBoard: Record<string, Card[]> = {};
  for (const board of boards.values()) byBoard[board.id] = [];
  for (const { card, path } of cards.values()) {
    const board = boards.get(card.boardId);
    if (!board) {
      if (!boardPending.has(card.boardId)) issues.push({ path, reason: { code: "missing_board" } });
      continue;
    }
    byBoard[card.boardId].push(card);
    if (!card.archivedAt && !board.columns.some((c) => c.id === card.columnId)) {
      issues.push({ path, reason: { code: "unknown_column" } });
    }
  }

  return {
    boards: sortBoards([...boards.values()]),
    cards: byBoard,
    presence,
    settings: withImage(settings, images),
    issues: issues.sort((a, b) => a.path.localeCompare(b.path)),
    comments: groupComments([...comments.values()]),
    history,
    agents,
    attachments: groupAttachments([...attachments.values()]),
    info,
    conflicts,
  };
}

function groupAttachments(list: Attachment[]): Record<string, Attachment[]> {
  const out: Record<string, Attachment[]> = Object.create(null);
  for (const a of list.sort((x, y) => x.createdAt.localeCompare(y.createdAt))) (out[a.cardId] ??= []).push(a);
  return out;
}

function groupComments(list: CardComment[]): Record<string, CardComment[]> {
  const out: Record<string, CardComment[]> = Object.create(null);
  for (const c of list.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) (out[c.cardId] ??= []).push(c);
  return out;
}
