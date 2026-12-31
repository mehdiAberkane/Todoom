// The data folder itself: its lock, its files read and written with the app's rules, the boards and cards found in it, and a card saved with its history.
import { close, closeSync, existsSync, fstat, fstatSync, fsyncSync, lstat, lstatSync, mkdirSync, open, openSync, readdir, readdirSync, readFile, readFileSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Board, Card, Column, Author, CardComment, HistoryEvent, Claim, MergeRequest } from "../../src/types";
import { boardProblem, cardProblem, isId, MAX_DATA_FILE_BYTES, type IssueReason, commentProblem, historyProblem } from "../../src/lib/validate";
import { cardFileId, conflictDestination, isBoardFile, isNewerFile } from "../../src/lib/conflicts";
import { nextUpdatedAt } from "../../src/lib/ids";
import { priorityOf } from "../../src/lib/priority";
import { columnRole } from "../../src/lib/links";
import { deriveKey, keyHolder, parseRef, refOf, reservedKeys } from "../../src/lib/shortid";
import { capped, changesBetween, eventsFor, historyPath, writerName } from "../../src/lib/activity";
import { branchName, safeBranch } from "../../src/lib/dev";
import { claimLabel } from "../../src/lib/claim";
import { archiveDir } from "../../src/lib/coldStorage";
import "../../src/lib/allTexts";
import { byOrder, orderColumn } from "../../src/lib/sorting";
import { periodRange, PERIODS, type Period } from "../../src/lib/activityFeed";
import { isAsleep, type Repeat } from "../../src/lib/recurring";
import { toISODate, validDue } from "../../src/lib/utils";
import { byAgent, isRunning, spentMs } from "../../src/lib/timeTracking";
import { acquireLock, type LockOptions } from "../lock";
import { LocalTrash } from "../localTrash";
import { appAhead, presencePath } from "../../src/lib/version";

export class TodoomError extends Error {}

/** The card changed on disk between its reading and its writing: the operation is done again on the fresh version. */
export class StaleCard extends Error {}

const APP_ID = "fr.devsecopsforce.todoom";

/** The app's « board.untitled »: the command speaks French. */
const UNTITLED = "Sans nom";

/** Where the app keeps its config.json on this system. */
export function appConfigPath(): string {
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), APP_ID, "config.json");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", APP_ID, "config.json");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), APP_ID, "config.json");
}

/** Lowercase, no accents, single spaces: "À faire" and "a  FAIRE" are the same column. */
export const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** The item named `wanted`: exact name first, then a unique name that starts with it. */
export function byName<T extends { id: string; name: string }>(items: T[], wanted: string, what: string): T {
  const w = normalize(wanted);
  if (!w) throw new TodoomError(`${what} : nom vide`);
  const exact = items.filter((i) => normalize(i.name) === w || i.id === wanted);
  if (exact.length === 1) return exact[0];
  const prefix = items.filter((i) => normalize(i.name).startsWith(w));
  if (exact.length === 0 && prefix.length === 1) return prefix[0];
  const names = items.map((i) => `« ${i.name} »`).join(", ");
  throw new TodoomError(
    exact.length > 1 || prefix.length > 1
      ? `${what} : « ${wanted} » correspond à plusieurs noms. Choix : ${names}`
      : `${what} : « ${wanted} » introuvable. Choix : ${names || "aucun"}`,
  );
}

/**
 * A path under the data folder that goes through a link (symbolic link, or
 * NTFS junction on Windows) could lead out of it: refused, as in the app. The
 * folder itself is the user's choice, and may be one.
 */
export function refuseLinks(root: string, path: string): Stats | undefined {
  const rel = relative(root, path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new TodoomError(`Hors du dossier de données : ${path}`);
  let at = root;
  let stat: Stats | undefined;
  for (const part of rel.split(sep)) {
    at = join(at, part);
    try {
      stat = lstatSync(at);
    } catch {
      return undefined; // nothing there yet: what follows doesn't exist either
    }
    if (stat.isSymbolicLink()) throw new TodoomError(`${rel.split(sep).join("/")} passe par un lien : refusé, il pourrait mener hors du dossier Todoom.`);
  }
  return stat;
}

/** A folder under the data folder, made if missing, never through a link. */
export function mkdirUnder(root: string, dir: string) {
  refuseLinks(root, dir);
  mkdirSync(dir, { recursive: true });
}

/**
 * The text of the files read, for the MCP server which stays up (TOD-157): on
 * Google Drive, reading a file again can be slow. A file is read again as soon as
 * its size, dates or inode differ. The text is kept, not the value parsed: a
 * caller that changes what it got changes nothing for the next one.
 */
const cache = new Map<string, { stat: string; text: string }>();
let cachedChars = 0;
const MAX_CACHED_CHARS = 64 * 1024 * 1024;
const signature = (s: Stats) => `${s.size} ${s.mtimeMs} ${s.ctimeMs} ${s.ino}`;

/** For tests: told each time a data file is read from disk. */
export const reading: { onDisk?: (path: string) => void } = {};

export function keep(path: string, stat: string, text: string) {
  if (cachedChars + text.length > MAX_CACHED_CHARS) {
    cache.clear();
    cachedChars = 0;
  }
  cachedChars += text.length - (cache.get(path)?.text.length ?? 0);
  cache.set(path, { stat, text });
}

/**
 * A file of a folder already checked by refuseLinks: its own lstat is enough (TOD-249).
 * Checking every part of the path again for each file was a fifth of a search's time.
 */
function refuseLink(root: string, path: string): Stats | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new TodoomError(`${shown(root, path)} passe par un lien : refusé, il pourrait mener hors du dossier Todoom.`);
  return stat;
}

/** Whether a folder is there, reached without a link; one reached through a link reads as empty. */
function plainFolder(root: string, dir: string): boolean {
  try {
    return !!refuseLinks(root, dir)?.isDirectory();
  } catch {
    return false;
  }
}

/** How many files are read at once by warm(). */
const READS_AT_ONCE = 32;

/** What fails is left out: the reading that follows says why. */
async function eachAtOnce<T>(items: T[], work: (item: T) => Promise<void>) {
  let next = 0;
  const line = async () => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, line));
}

/**
 * The text of the file `sign` was taken from (see signature), or nothing: another file, or
 * a link's target, put in its place since is opened but never read.
 */
function readVery(path: string, sign: string): Promise<string | undefined> {
  return new Promise((done) =>
    open(path, "r", (missing, fd) => {
      if (missing) return done(undefined);
      const end = (text?: string) => close(fd, () => done(text));
      fstat(fd, (lost, opened) => {
        if (lost || signature(opened) !== sign) return end();
        reading.onDisk?.(path);
        readFile(fd, "utf8", (failed, text) => end(failed ? undefined : text));
      });
    }),
  );
}

/** The signature of a data file as it is now, never through a link; nothing for what isn't one, or is too big. */
function signNow(file: Listing[number]): Promise<string | undefined> {
  return new Promise((done) =>
    lstat(file.path, (gone, stat) => {
      if (gone || !stat.isFile() || stat.size > MAX_DATA_FILE_BYTES) return done(undefined);
      if (stat.mtimeMs < (file.since ?? 0)) file.old = true;
      done(signature(stat));
    }),
  );
}

/**
 * Reads files into the cache, many at once (TOD-249): opening a file is what costs on
 * Windows, 0.7 ms each and one after the other. The reading that follows checks each
 * file as usual, and reads again one that changed since. `since`: only those written after.
 */
function warmFiles(files: Listing) {
  return eachAtOnce(files, async (file) => {
    const sign = await signNow(file);
    if (!sign || file.old) return;
    const hit = cache.get(file.path);
    file.text = hit?.stat === sign ? hit.text : await readVery(file.path, sign);
    if (file.text !== undefined && hit?.stat !== sign) keep(file.path, sign, file.text);
  });
}

/** The .json files of a folder, as warm() listed them; `old`: not written since the date asked, `text`: what it read. */
type Listing = { path: string; since?: number; old?: boolean; text?: string }[];

/** A data file, unless it is over MAX_DATA_FILE_BYTES: then not read at all (the callers skip it, as the app does). `inChecked`: its folder went through refuseLinks. */
export function readJson(root: string, path: string, inChecked = false): unknown {
  const seen = inChecked ? refuseLink(root, path) : refuseLinks(root, path);
  const hit = cache.get(path);
  if (seen && hit?.stat === signature(seen)) return JSON.parse(hit.text);
  // Opened once: the size checked is the size of the file read, even if it is replaced meanwhile.
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (stat.size > MAX_DATA_FILE_BYTES) throw new TodoomError(`${path} est trop gros (${(stat.size / 1024 / 1024).toFixed(1)} Mo, au plus 5 Mo) : ignoré.`);
    reading.onDisk?.(path);
    const text = readFileSync(fd, "utf8");
    const value: unknown = JSON.parse(text);
    keep(path, signature(stat), text);
    return value;
  } finally {
    closeSync(fd);
  }
}

/** The path as the app names it: relative to the data folder, with « / ». */
export const shown = (root: string, path: string) => relative(root, path).split(sep).join("/");

/**
 * Never writes over a file that couldn't be read, as the app: the app lists it
 * for the user to repair, and writing over it would destroy what is left of it.
 */
function refuseUnreadable(root: string, path: string) {
  try {
    readJson(root, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    if (e instanceof TodoomError) throw e; // too big, or through a link: already said
    throw new TodoomError(`${shown(root, path)} est illisible : il n'est pas écrasé. Répare-le ou supprime-le à la main.`);
  }
}

/** How many Store operations of this process hold the data folder's lock right now. */
let lockedWrites = 0;

/**
 * Every write of the data folder goes through the lock (TOD-230): an operation left out of
 * the list at the bottom of this file fails here, in the tests, instead of racing another
 * conversation in silence.
 */
export function mustHoldLock(path: string) {
  if (!lockedWrites) throw new Error(`Écriture hors verrou : ${path}. Ajoute l'opération à la liste des opérations sous verrou (cli/store.ts).`);
}

/**
 * A small file read whole, or null when it is bigger than `max`: opened once, so the size
 * checked is the one of the file read, even if it is replaced meanwhile. Throws when it can't be opened.
 */
export function readBounded(path: string, max: number): string | null {
  const fd = openSync(path, "r");
  try {
    return fstatSync(fd).size > max ? null : readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Writes through a temporary file, so the app and Drive never see half a file; never past MAX_DATA_FILE_BYTES. */
export function writeAtomic(root: string, path: string, data: unknown) {
  mustHoldLock(path);
  const text = JSON.stringify(data, null, 2) + "\n";
  if (Buffer.byteLength(text) > MAX_DATA_FILE_BYTES) throw new TodoomError(`Refusé : le fichier dépasserait 5 Mo (${path}).`);
  refuseLinks(root, path);
  refuseUnreadable(root, path);
  // A name of its own, created new: never written through a link left there.
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "wx");
    try {
      writeFileSync(fd, text, "utf8");
      fsyncSync(fd); // on disk before it takes the file's place
    } finally {
      closeSync(fd);
    }
    renameRetrying(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Drive or an antivirus holds a file for a moment: the rename is tried again before giving up. */
export function renameRetrying(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 5 || !["EBUSY", "EPERM", "EACCES"].includes(code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * attempt);
    }
  }
}

/**
 * The cards column by column, each column in the order the app shows it (its
 * sort: priority…, or by hand): the first card of « À faire » is the one at the top
 * on screen. Cards of a column that no longer exists come last.
 */
function inBoardOrder(cards: Card[], board: Board): Card[] {
  const byPlace = [...cards].sort(byOrder);
  const known = new Set(board.columns.map((c) => c.id));
  return [
    ...board.columns.flatMap((column) => orderColumn(byPlace.filter((c) => c.columnId === column.id), column, board)),
    ...byPlace.filter((c) => !known.has(c.columnId)),
  ];
}

/**
 * Whether a card belongs to a listing: the board's cards (not archived, not a
 * routine's next card still waiting, TOD-82), the archived ones, or the waiting ones.
 */
export function listed(card: Card, wanted: { archived?: boolean; waiting?: boolean } = {}, today = toISODate(new Date())): boolean {
  if (wanted.archived) return !!card.archivedAt;
  if (card.archivedAt) return false;
  return isAsleep(card, today) === !!wanted.waiting;
}

/** Why a card or board is refused, in a sentence. */
export function refusal(what: string, problem: IssueReason): string {
  const e = what === "Carte" || what === "Fiche" ? "e" : "";
  if (problem.code === "too_long") return `${what} refusé${e} : le champ « ${problem.field} » est trop long (au plus ${problem.max?.toLocaleString("fr-FR")})`;
  return `${what} refusé${e} (${problem.code}${problem.field ? ` : ${problem.field}` : ""})`;
}

/** A card with names instead of ids, for people and agents. */
export interface CardView {
  /** Why the card is not where it was asked to go. */
  note?: string;
  id: string;
  /** Short id such as SOL-42, or null while the app hasn't numbered the card yet. */
  ref: string | null;
  board: string;
  boardId: string;
  column: string | null;
  columnId: string;
  title: string;
  description: string;
  labels: string[];
  priority: string | null;
  /** Its own color, or null: its priority's. */
  color: string | null;
  due: string | null;
  checklist: Card["checklist"];
  links: Card["links"];
  branch: string | null;
  /** While the card has no branch: the name its branch should get (the board's format). */
  suggestedBranch?: string;
  mergeRequest: MergeRequest | null;
  claimedBy: Claim | null;
  /** A routine: when the card is done, the next one comes, one period later. */
  repeat: Repeat["every"] | null;
  /** The next card of a routine waits off the board (not listed) until this day. */
  wakeOn?: string;
  /** Time worked (TOD-267): minutes in all, those of agents, and whether a timer runs. */
  time?: { minutes: number; agentMinutes: number; running: boolean };
  order: number;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Who is writing: this computer, plus the agent and conversation when given
 * (TODOOM_AGENT, TODOOM_CONVERSATION). `tool` names this program's history
 * file next to the app's: <computer>-cli.json or <computer>-mcp.json.
 */
export interface Identity {
  author: Author;
  tool: "cli" | "mcp";
}

export function identity(tool: Identity["tool"], agent = process.env.TODOOM_AGENT): Identity {
  const conversation = process.env.TODOOM_CONVERSATION;
  return { tool, author: { host: hostname(), ...(agent ? { agent } : {}), ...(conversation ? { conversation } : {}) } };
}

/** The data folder itself: its lock, its files read and written with the app's rules, the boards and cards found in it, and a card saved with its history. */
export abstract class FolderStore {
  /** Locks held by this Store (an operation may call another one, as branch --save calls update). */
  protected held = 0;

  constructor(
    readonly dir: string,
    readonly who: Identity = identity("cli"),
    /** The lock around each write; its files go to Todoom's local settings folder unless said otherwise. */
    readonly lock: LockOptions = { dir: process.env.TODOOM_LOCK_DIR || dirname(appConfigPath()) },
  ) {}

  /**
   * Runs a write operation under the data folder's lock (see lock.ts), done again
   * from the start when a card changed on disk meanwhile (the app may write too):
   * a claim then sees the fresh holder, a number the fresh cards.
   */
  locked<T>(operation: () => T): T {
    if (this.held) return operation();
    const release = acquireLock(this.dir, this.lock);
    this.held++;
    lockedWrites++;
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          return operation();
        } catch (e) {
          if (!(e instanceof StaleCard) || attempt >= 3) throw e instanceof StaleCard ? new TodoomError(e.message) : e;
        }
      }
    } finally {
      this.held--;
      lockedWrites--;
      release();
    }
  }

  /** For tests: called just before a card is written, to change it underneath. */
  beforeWrite?: (card: Card) => void;

  protected boardDir(id: string) {
    return join(this.dir, "boards", id);
  }

  protected boardIds(): string[] {
    return readdirSync(join(this.dir, "boards"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(this.dir, "boards", d.name, "board.json")))
      .map((d) => d.name);
  }

  /**
   * The one board this Store may see, when it is restricted to it (`todoom mcp
   * --board`): the others are as if they didn't exist, for reading as for writing.
   */
  protected scope?: string;

  /** Cards found to share their number with others, by id (TOD-151). */
  protected twins = new Map<string, string[]>();

  /** Restricts this Store to one board, given by name: an agent of a project only sees its board. */
  restrictTo(boardName: string): Board {
    const board = byName(this.allBoards(true), boardName, "Tableau");
    this.scope = board.id;
    return board;
  }

  /** Boards that read and pass the checks; broken files are skipped, as in the app. */
  boards(includeTrashed = false): Board[] {
    const all = this.allBoards(includeTrashed);
    return this.scope ? all.filter((b) => b.id === this.scope) : all;
  }

  /** Every board of the folder, whatever the restriction (keys must stay unique across all). */
  /**
   * A board's board.json as the app reads it (TOD-227): of board.json and its Drive
   * conflict copies (« board (1).json »), the one updated last; board.json on a tie.
   * A copy that can't be used is left out.
   */
  protected boardFile(id: string): unknown {
    const main = readJson(this.dir, join(this.boardDir(id), "board.json")) as Board;
    let best = { name: "board.json", raw: main };
    for (const name of readdirSync(this.boardDir(id))) {
      if (name === "board.json" || !isBoardFile(name)) continue;
      try {
        const raw = readJson(this.dir, join(this.boardDir(id), name)) as Board;
        if (boardProblem(raw) || raw.id !== id) continue;
        if (isNewerFile({ name, updatedAt: raw.updatedAt }, { name: best.name, updatedAt: best.raw.updatedAt })) best = { name, raw };
      } catch {
        /* unreadable: reported by the app */
      }
    }
    return best.raw;
  }

  protected allBoards(includeTrashed = false): Board[] {
    const boards: Board[] = [];
    for (const id of this.boardIds()) {
      try {
        const raw = this.boardFile(id);
        // The id is also the folder name: one that differs (« ../x ») would lead out of the data folder.
        if (boardProblem(raw) || (raw as Board).id !== id) continue;
        const b = raw as Board;
        // A board without a name is named as the app names it (TOD-170).
        if (includeTrashed || !b.archivedAt) boards.push({ ...b, name: b.name ?? UNTITLED, columns: b.columns ?? [], labels: b.labels ?? [] });
      } catch {
        /* unreadable: reported by the app */
      }
    }
    return boards.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
  }

  /** A board by name or id: the ones in use go before those in the trash, unless `trashedFirst`. */
  board(wanted: string, trashedFirst = false): Board {
    const all = this.boards(true);
    const w = normalize(wanted);
    const preferred = (b: Board) => !!b.archivedAt === trashedFirst;
    // A full name beats the start of another one, whichever of the two is in the trash.
    const exact = all.filter((b) => normalize(b.name) === w || b.id === wanted);
    if (exact.length) {
      const first = exact.filter(preferred);
      return byName(first.length ? first : exact, wanted, "Tableau");
    }
    const started = all.filter((b) => preferred(b) && normalize(b.name).startsWith(w));
    return w && started.length === 1 ? started[0] : byName(all, wanted, "Tableau");
  }

  cards(board: Board): Card[] {
    const cards = [...this.cardFiles(board).values()].map((f) => withDefaults(f.raw, board));
    return inBoardOrder(cards, board);
  }

  /**
   * The card files of a board, one per card, by the app's rule (TOD-151): named after
   * the card (<id>.json, or a Drive conflict copy « <id> (n).json »), the one updated
   * last winning. `only` reads that card's files alone.
   */
  protected cardFiles(board: Board, only?: string): Map<string, { name: string; raw: Card }> {
    const dir = join(this.boardDir(board.id), "cards");
    const found = new Map<string, { name: string; raw: Card }>();
    const listed = only === undefined ? this.listedCards.get(dir) : undefined;
    if (!listed && !plainFolder(this.dir, dir)) return found;
    for (const { name, text } of listed?.map((f) => ({ name: basename(f.path), text: f.text })) ?? readdirSync(dir).map((name) => ({ name, text: undefined }))) {
      const id = cardFileId(name);
      if (!id || (only !== undefined && id !== only)) continue;
      try {
        const raw = (text === undefined ? readJson(this.dir, join(dir, name), true) : JSON.parse(text)) as Card;
        // The id is the file's, and the card is this board's.
        if (cardProblem(raw) || raw.id !== id || (typeof raw.boardId === "string" && raw.boardId !== board.id)) continue;
        const prev = found.get(id);
        if (!prev || isNewerFile({ name, updatedAt: raw.updatedAt }, { name: prev.name, updatedAt: prev.raw.updatedAt })) found.set(id, { name, raw });
      } catch {
        /* unreadable: reported by the app */
      }
    }
    return found;
  }

  /** The date of the card as it is on disk now ("" without one); undefined when no file holds it. */
  protected stamp(board: Board, id: string): string | undefined {
    const found = this.cardFiles(board, id).get(id);
    if (found) return found.raw.updatedAt ?? "";
    // A file that can't be used is still there: never written over.
    const main = join(this.boardDir(board.id), "cards", `${id}.json`);
    return existsSync(main) ? ((readJson(this.dir, main) as Card).updatedAt ?? "") : undefined;
  }

  /** Puts a conflict copy away (conflictDestination): kept, no longer read (TOD-227). */
  protected putAwayCopy(rel: string) {
    const away = conflictDestination(rel, Date.now());
    if (!away) return;
    const from = join(this.dir, ...rel.split("/"));
    if (!existsSync(from)) return;
    mustHoldLock(from);
    const to = join(this.dir, ...away.split("/"));
    mkdirUnder(this.dir, dirname(to));
    refuseLinks(this.dir, from);
    renameSync(from, to);
  }

  /** Puts the conflict copies of a card away, in the board's conflicts/ folder: kept, no longer read. */
  protected putAwayCopies(board: Board, id: string) {
    const dir = join(this.boardDir(board.id), "cards");
    if (!existsSync(dir)) return;
    const copies = readdirSync(dir).filter((n) => cardFileId(n) === id && n !== `${id}.json`);
    if (!copies.length) return;
    const away = join(this.boardDir(board.id), "conflicts");
    mkdirUnder(this.dir, away);
    for (const name of copies) {
      const from = join(dir, name);
      refuseLinks(this.dir, from);
      renameSync(from, join(away, `${name.slice(0, -5)} ${Date.now()}.json`));
    }
  }

  /** A card by its short id (SOL-42), its id, or a unique start of its id, on any board. */
  /** `boards`: every board (trash included) when the caller has already read them (TOD-95). */
  card(wanted: string, boards?: Board[]): { card: Card; board: Board } {
    const ref = parseRef(wanted);
    if (ref) {
      // Two boards with one key (two computers at once): the one keeping it, as the app decides (TOD-274).
      const board = keyHolder(boards ?? this.boards(true), ref.key);
      // Two cards with one number (two computers at once): the oldest keeps it, as the app decides.
      const [card, ...twins] = board ? this.cards(board).filter((c) => c.number === ref.number).sort(byAge) : [];
      if (twins.length) this.twins.set(card.id, twins.map((c) => c.id));
      if (board && card) return { card, board };
      throw new TodoomError(`Carte « ${wanted} » introuvable`);
    }
    const id = wanted.trim();
    if (!/^[\w-]+$/.test(id)) throw new TodoomError(`Identifiant de carte invalide : ${wanted}`);
    const found: { card: Card; board: Board }[] = [];
    for (const board of boards ?? this.boards(true)) {
      const exact = join(this.boardDir(board.id), "cards", `${id}.json`);
      if (existsSync(exact) || this.cardFiles(board, id).has(id)) return { card: this.readCard(board, id), board };
      if (id.length >= 4) for (const c of this.cards(board)) if (c.id.startsWith(id)) found.push({ card: c, board });
    }
    if (found.length === 1) return found[0];
    throw new TodoomError(found.length ? `Identifiant « ${wanted} » ambigu (${found.length} cartes)` : `Carte « ${wanted} » introuvable`);
  }

  protected readCard(board: Board, id: string): Card {
    const found = this.cardFiles(board, id).get(id);
    if (found) return withDefaults(found.raw, board);
    // No usable file: say what is wrong with the main one.
    const raw = readJson(this.dir, join(this.boardDir(board.id), "cards", `${id}.json`));
    const problem = cardProblem(raw) ?? ((raw as Card).id !== id ? { code: "bad_field", field: "id" } : null);
    if (problem) throw new TodoomError(`Fichier de la carte ${id} invalide (${problem.code}${problem.field ? ` : ${problem.field}` : ""})`);
    return withDefaults(raw as Card, board);
  }

  /** A card of the board's archive kept apart (TOD-122), or null: absent, unreadable, or not archived. */
  protected readCold(board: Board, id: string): Card | null {
    if (!isId(id)) return null;
    const path = join(this.dir, archiveDir(board.id, id), "card.json");
    if (!existsSync(path)) return null;
    try {
      const raw = readJson(this.dir, path);
      if (cardProblem(raw) || (raw as Card).id !== id || !(raw as Card).archivedAt) return null;
      return withDefaults(raw as Card, board);
    } catch {
      return null;
    }
  }

  /**
   * The cards of a board filed away in its archive (TOD-122): archived over a month
   * ago, they are read only when asked. A card also on the board is left out: that copy wins.
   */
  coldCards(board: Board, live = this.cards(board)): Card[] {
    const dir = join(this.boardDir(board.id), "archive");
    if (!existsSync(dir)) return [];
    refuseLinks(this.dir, dir);
    const onBoard = new Set(live.map((c) => c.id));
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !onBoard.has(e.name))
      .flatMap((e) => this.readCold(board, e.name) ?? [])
      .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  }

  /** The archived cards of a board: those still on it, in its order, then those filed away. */
  archivedCards(board: Board): Card[] {
    const live = this.cards(board);
    return [...live.filter((c) => c.archivedAt), ...this.coldCards(board, live)];
  }

  /**
   * A card on a board, or else filed away in a board's archive (TOD-122): `cold`
   * says which. Only for reading it, restoring it, or deleting it for good.
   */
  anyCard(wanted: string, boards?: Board[]): { card: Card; board: Board; cold: boolean } {
    try {
      return { ...this.card(wanted, boards), cold: false };
    } catch (e) {
      if (!(e instanceof TodoomError)) throw e;
      const ref = parseRef(wanted);
      const all = boards ?? this.boards(true);
      const holder = ref && keyHolder(all, ref.key);
      for (const board of all) {
        if (ref && board.id !== holder?.id) continue;
        const card = ref ? this.coldCards(board).find((c) => c.number === ref.number) : this.readCold(board, wanted.trim());
        if (card) return { card, board, cold: true };
      }
      throw e;
    }
  }

  /** Where a card's comments, history or attachments are: on the board, or in its archive. */
  protected followers(board: Board, kind: "comments" | "history" | "attachments", cardId: string, cold = false): string {
    return cold ? join(this.dir, archiveDir(board.id, cardId), kind) : join(this.boardDir(board.id), kind, cardId);
  }

  /**
   * Brings a card back from its board's archive with what went with it, as the app
   * does (archive.rs): what follows it first, the card last; a copy of the card
   * already on the board wins. Done again, it finishes an interrupted move.
   */
  protected bringBack(board: Board, cardId: string) {
    const cold = join(this.dir, archiveDir(board.id, cardId));
    const card = join(cold, "card.json");
    const live = join(this.boardDir(board.id), "cards", `${cardId}.json`);
    const folders = (["comments", "history", "attachments"] as const).map((kind) => ({ from: join(cold, kind), to: this.followers(board, kind, cardId) }));
    // Both ends of every move, before the first one: a link would take files from outside the folder (TOD-184).
    for (const path of [card, live, ...folders.flatMap(({ from, to }) => [from, to])]) refuseLinks(this.dir, path);
    for (const { from, to } of folders) {
      if (!existsSync(from)) continue;
      for (const e of readdirSync(from, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        mkdirUnder(this.dir, to);
        renameSync(join(from, e.name), join(to, e.name));
      }
      rmSync(from, { recursive: true, force: true });
    }
    if (existsSync(card)) {
      if (existsSync(live)) rmSync(card, { force: true });
      else renameSync(card, live);
    }
    rmSync(cold, { recursive: true, force: true });
  }

  /**
   * Changes board.json as read now (under the lock), keeping every field the
   * change doesn't touch, with the app's checks and an updatedAt that moves on.
   */
  protected writeBoard(board: Board, change: (raw: Board) => Board): Board {
    const path = join(this.boardDir(board.id), "board.json");
    // From the copy the app shows, if Drive left a newer one: written in board.json, it wins.
    const raw = this.boardFile(board.id) as Board;
    const next = { ...change(raw), updatedAt: nextUpdatedAt(raw.updatedAt) };
    const problem = boardProblem(next);
    if (problem) throw new TodoomError(refusal("Tableau", problem));
    writeAtomic(this.dir, path, next);
    return { ...next, columns: next.columns ?? [], labels: next.labels ?? [] };
  }

  /** The board's key, given now (and written) if it has none yet, by the same rule as the app. */
  protected ensureKey(board: Board): Board {
    if (board.key) return board;
    const key = deriveKey(board.name, reservedKeys(this.allBoards(true)));
    const path = join(this.boardDir(board.id), "board.json");
    const raw = this.boardFile(board.id) as Board;
    writeAtomic(this.dir, path, { ...raw, key, updatedAt: nextUpdatedAt(raw.updatedAt) });
    return { ...board, key };
  }

  column(board: Board, wanted: string): Column {
    return byName(board.columns, wanted, `Colonne (tableau « ${board.name} »)`);
  }

  view(card: Card, board: Board): CardView {
    return {
      id: card.id,
      ref: refOf(board, card),
      board: board.name,
      boardId: board.id,
      column: board.columns.find((c) => c.id === card.columnId)?.name ?? null,
      columnId: card.columnId,
      title: card.title,
      description: card.description,
      labels: card.labels.map((id) => board.labels.find((l) => l.id === id)?.name ?? id),
      priority: priorityOf(board, card)?.name ?? null,
      color: card.color ?? null,
      due: card.due,
      ...(card.start ? { start: card.start } : {}),
      ...(card.estimate ? { estimate: card.estimate } : {}),
      // Time worked (TOD-267): minutes in all, those of agents, and whether a timer runs.
      ...(card.time?.length
        ? { time: { minutes: Math.round(spentMs(card) / 60_000), agentMinutes: Math.round(spentMs(card, Date.now(), byAgent) / 60_000), running: isRunning(card) } }
        : {}),
      ...(card.remindAt ? { remindAt: card.remindAt } : {}),
      checklist: card.checklist,
      links: card.links,
      branch: card.branch,
      ...(card.branch ? {} : { suggestedBranch: branchName(card, board) }),
      mergeRequest: card.mergeRequest,
      claimedBy: card.claimedBy,
      repeat: card.repeat?.every ?? null,
      ...(card.wakeOn ? { wakeOn: card.wakeOn } : {}),
      order: card.order,
      archived: !!card.archivedAt,
      archivedAt: card.archivedAt,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
    };
  }

  /** Position at the bottom (or top) of a column, among the cards still on the board. */
  /** `cards`: the board's cards when the caller has already read them (TOD-95). */
  protected position(board: Board, columnId: string, where: "top" | "bottom", except?: string, cards = this.cards(board)): number {
    const orders = cards
      .filter((c) => c.columnId === columnId && !c.archivedAt && c.id !== except)
      .map((c) => c.order);
    if (!orders.length) return 0;
    return where === "top" ? Math.min(...orders) - 1 : Math.max(...orders) + 1;
  }

  /** Checks the card like the app does when loading it, then writes it. */
  protected save(board: Board, card: Card, previous?: Card): Card {
    const saved = { ...card, updatedAt: nextUpdatedAt(previous?.updatedAt) };
    checkCard(saved);
    const path = join(this.boardDir(board.id), "cards", `${card.id}.json`);
    // Read again just before writing: changed since (by the app, or before the lock), the operation starts over.
    this.beforeWrite?.(card);
    const onDisk = this.stamp(board, card.id);
    if (onDisk !== (previous ? (previous.updatedAt ?? "") : undefined)) throw new StaleCard(`La carte ${card.id} a changé pendant l'écriture : réessaie.`);
    // A history that can't be read refuses the change before anything is written.
    this.readHistory(board, card.id);
    // A board the app has just made has no cards folder yet (TOD-167).
    mkdirUnder(this.dir, dirname(path));
    writeAtomic(this.dir, path, saved);
    this.putAwayCopies(board, card.id);
    this.record(board, previous, saved);
    return saved;
  }

  /** Adds what changed to this tool's history file of the card, as the app does for its own. */
  protected record(board: Board, previous: Card | undefined, next: Card) {
    this.appendEvents(board, next, eventsFor(changesBetween(previous, next, board), this.who.author));
  }

  /** This tool's history of a card. Only a missing file starts a new one: one that can't be read is never written over. */
  protected readHistory(board: Board, cardId: string) {
    const writer = writerName(this.who.author.host, this.who.tool);
    const path = join(this.dir, historyPath(board.id, cardId, writer));
    const unreadable = () =>
      new TodoomError(`Rien n'est changé : l'historique ${shown(this.dir, path)} est illisible : il n'est pas écrasé. Répare-le ou supprime-le à la main.`);
    let raw: unknown;
    try {
      raw = readJson(this.dir, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw unreadable();
    }
    if (raw !== undefined && historyProblem(raw)) throw unreadable();
    return { writer, path, earlier: (raw as { events: HistoryEvent[] } | undefined)?.events ?? [] };
  }

  protected appendEvents(board: Board, next: Card, events: HistoryEvent[]) {
    if (!events.length) return;
    const { writer, path, earlier } = this.readHistory(board, next.id);
    mkdirUnder(this.dir, dirname(path));
    // Capped as in the app (TOD-92): the latest events, the creation always kept.
    writeAtomic(this.dir, path, { cardId: next.id, writer, events: capped([...earlier, ...events]) });
  }

  /** Comments of a card, oldest first. */
  comments(board: Board, cardId: string, cold = false): CardComment[] {
    return this.commentsIn(this.jsonFiles(this.followers(board, "comments", cardId, cold)));
  }

  protected commentsIn(files: unknown[]): CardComment[] {
    return files
      .filter((raw) => !commentProblem(raw))
      .map((raw) => raw as CardComment)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** History of a card from every computer and tool, oldest first. */
  history(board: Board, cardId: string, cold = false): HistoryEvent[] {
    return this.eventsIn(this.jsonFiles(this.followers(board, "history", cardId, cold)));
  }

  protected eventsIn(files: unknown[]): HistoryEvent[] {
    return files
      .filter((raw) => !historyProblem(raw))
      .flatMap((raw) => (raw as { events: HistoryEvent[] }).events)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  protected jsonFiles(dir: string): unknown[] {
    return plainFolder(this.dir, dir) ? this.jsonIn(dir) : [];
  }

  /** The .json files of a folder already checked, parsed; `since`: only those written after. */
  protected jsonIn(dir: string, since = 0): unknown[] {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        const path = join(dir, f);
        if (since && (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) return [];
        return this.jsonOr(path);
      });
  }

  /** A file of a folder already checked, parsed; nothing when it can't be read. */
  protected jsonOr(path: string, text?: string): unknown[] {
    try {
      return [text === undefined ? readJson(this.dir, path, true) : JSON.parse(text)];
    } catch {
      return [];
    }
  }

  /**
   * What warm() has just listed and read, for the operation that comes right after it
   * only: the comments and history by board folder then card, the cards by folder, and
   * every data file for checkFolder.
   */
  protected listed = new Map<string, Map<string, Listing>>();
  protected listedCards = new Map<string, Listing>();
  protected listedFolder?: Listing;

  /** The caller of warm() goes on before the event loop turns: later, everything is read again. */
  protected forgetSoon() {
    setImmediate(() => {
      this.listed = new Map();
      this.listedCards = new Map();
      this.listedFolder = undefined;
    });
  }

  /**
   * The comments or the history of every card of a board, by card: the folder is listed
   * once, not looked for card by card (TOD-249). `since`: only the files written after,
   * but all those of the cards in `whole`.
   */
  protected followersOf(board: Board, kind: "comments" | "history", since = 0, whole?: Set<string>): Map<string, unknown[]> {
    const root = join(this.boardDir(board.id), kind);
    const found = new Map<string, unknown[]>();
    const listed = this.listed.get(root);
    if (listed) {
      for (const [id, files] of listed) {
        found.set(id, whole?.has(id) ? this.jsonIn(join(root, id)) : files.filter((f) => !f.old).flatMap((f) => this.jsonOr(f.path, f.text)));
      }
      return found;
    }
    if (!plainFolder(this.dir, root)) return found;
    // A link in the list is not a folder: left out.
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory() && isId(e.name)) found.set(e.name, this.jsonIn(join(root, e.name), whole?.has(e.name) ? 0 : since));
    }
    return found;
  }

  /**
   * Reads the cards of every board, and their comments or history if asked, into the
   * cache, many files at once (TOD-249): called before an operation that reads them all.
   * `since`: only the comments and history written after. Without it, that operation
   * gives the same answer, slower.
   */
  async warm(what: { comments?: boolean; history?: boolean; since?: number; board?: string } = {}) {
    const files: Listing = [];
    const folders: { path: string; into: Listing }[] = [];
    const listed = new Map<string, Map<string, Listing>>();
    const listedCards = new Map<string, Listing>();
    for (const board of what.board ? [this.board(what.board)] : this.boards()) {
      const cards = join(this.boardDir(board.id), "cards");
      if (plainFolder(this.dir, cards)) {
        const its = readdirSync(cards).filter((name) => name.endsWith(".json")).map((name) => ({ path: join(cards, name) }));
        files.push(...its);
        listedCards.set(cards, its);
      }
      for (const kind of ["comments", "history"] as const) {
        const root = join(this.boardDir(board.id), kind);
        if (!what[kind] || !plainFolder(this.dir, root)) continue;
        const byCard = new Map<string, Listing>();
        for (const e of readdirSync(root, { withFileTypes: true })) {
          if (!e.isDirectory() || !isId(e.name)) continue;
          byCard.set(e.name, []);
          folders.push({ path: join(root, e.name), into: byCard.get(e.name)! });
        }
        listed.set(root, byCard);
      }
    }
    await eachAtOnce(folders, ({ path, into }) => {
      return new Promise((done) =>
        readdir(path, (_gone, names = []) => {
          for (const name of names) if (name.endsWith(".json")) into.push({ path: join(path, name), since: what.since });
          files.push(...into);
          done();
        }),
      );
    });
    await warmFiles(files);
    this.listed = listed;
    this.listedCards = listedCards;
    this.forgetSoon();
  }

  /** What activity() reads for that period. */
  async warmActivity(period = "today") {
    if (PERIODS.includes(period as Period)) await this.warm({ comments: true, history: true, since: writtenFor(periodRange(period as Period).since) });
  }

  /** The same for checkFolder, which reads every data file. */
  async warmFolder() {
    if (this.scope) return;
    const files: Listing = dataFiles(this.dir).filter(checked).map((rel) => ({ path: join(this.dir, ...rel.split("/")) }));
    await warmFiles(files);
    this.listedFolder = files;
    this.forgetSoon();
  }

  /** The version of this computer's app when it is later than `command` (TOD-263), from its presence file; else null. */
  appAhead(command: string): string | null {
    try {
      const text = readBounded(join(this.dir, ...presencePath(hostname()).split("/")), 4096);
      return text === null ? null : appAhead(JSON.parse(text), command);
    } catch {
      return null;
    }
  }

  /** A card in a list of several boards: what tells it apart, without its description. */
  protected summary(card: Card, board: Board) {
    const v = this.view(card, board);
    return { id: v.id, ref: v.ref, board: v.board, column: v.column, title: v.title, priority: v.priority, labels: v.labels, due: v.due, claimedBy: v.claimedBy ? claimLabel(v.claimedBy) : null, updatedAt: v.updatedAt };
  }

  /** Where a card stands, to tell an idea already done or refused from one still to do (TOD-327). */
  protected stateOf(card: Card, board: Board): "archived" | "done" | "abandoned" | "open" {
    if (card.archivedAt) return "archived";
    const column = board.columns.find((c) => c.id === card.columnId);
    const role = column && columnRole(column);
    return role === "done" || role === "abandoned" ? role : "open";
  }

  /**
   * Where this computer's app keeps its snapshots (TOD-109): outside the synced
   * folder, so each computer only sees its own. TODOOM_SNAPSHOT_DIR changes it.
   */
  snapshotDir = process.env.TODOOM_SNAPSHOT_DIR || defaultSnapshotDir();

  /**
   * The local trash (TOD-260): what is deleted for good is copied there first, next
   * to the snapshots, out of Drive, and kept 30 days. TODOOM_TRASH_DIR changes it.
   */
  get localTrash(): LocalTrash {
    return new LocalTrash(process.env.TODOOM_TRASH_DIR || join(dirname(this.snapshotDir), "trash"), (p) => refuseLinks(this.dir, p));
  }

  /** Copies paths of the data folder into the local trash before they are removed. */
  protected keepInTrash(paths: string[], label: string) {
    const { host, agent } = this.who.author;
    try {
      return this.localTrash.keep(this.dir, paths, { label, by: agent ? { host, agent } : { host } });
    } catch (e) {
      // Not copied: nothing is deleted.
      throw new TodoomError(`Copie dans la corbeille locale impossible, rien n'est supprimé : ${e instanceof Error ? e.message : e}`);
    }
  }

  /** This computer's own settings (TOD-121), next to its snapshots, as the app keeps them. TODOOM_LOCAL_SETTINGS changes it. */
  localSettingsPath = process.env.TODOOM_LOCAL_SETTINGS || join(dirname(defaultSnapshotDir()), "settings.json");
}

/** Where the app keeps its snapshots: Tauri's app_local_data_dir, then « snapshots ». */
export function defaultSnapshotDir(): string {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), APP_ID, "snapshots");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", APP_ID, "snapshots");
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), APP_ID, "snapshots");
}

/** What checkFolder reads: the archive is read on demand, put-away copies and snapshots never. */
export const checked = (rel: string) => !/^boards\/[^/]+\/(archive|conflicts)\//.test(rel) && !rel.startsWith("conflicts/");

/** The files that may hold what was done since `at`: a file is written when, or after, what it tells happened. A day of margin for clocks that differ. */
export const writtenFor = (at: string) => Date.parse(at) - 24 * 3600 * 1000;

/** The .json files of the data folder, as paths with « / », links neither followed nor listed. */
export function dataFiles(root: string, dir = root, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) dataFiles(root, path, out);
    else if (e.isFile() && e.name.endsWith(".json")) out.push(relative(root, path).split(sep).join("/"));
  }
  return out;
}

/** The checks of a card before it is written, as the app does when loading it. */
export function checkCard(card: Card) {
  if (card.due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(card.due)) throw new TodoomError(`Échéance invalide : ${card.due} (format AAAA-MM-JJ)`);
  if (!card.title.trim()) throw new TodoomError("Le titre ne peut pas être vide");
  const problem = cardProblem(card);
  if (problem) throw new TodoomError(refusal("Carte", problem));
}

/** Oldest first, as numbering() in the app orders cards that share a number. */
const byAge = (a: Card, b: Card) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Same defaults as the app for fields a script may have left out. */
function withDefaults(raw: Card, board: Board): Card {
  return {
    ...raw,
    boardId: raw.boardId ?? board.id,
    columnId: raw.columnId ?? board.columns[0]?.id ?? "",
    order: raw.order ?? 0,
    title: raw.title ?? "",
    description: raw.description ?? "",
    labels: raw.labels ?? [],
    priority: raw.priority ?? null,
    // A date written wrong reads as none (TOD-94), as in the app.
    due: validDue(raw.due),
    checklist: raw.checklist ?? [],
    links: raw.links ?? [],
    branch: safeBranch(raw.branch),
    mergeRequest: raw.mergeRequest ?? null,
    claimedBy: raw.claimedBy ?? null,
    archivedAt: raw.archivedAt ?? null,
    createdAt: raw.createdAt ?? "",
    updatedAt: raw.updatedAt ?? "",
  };
}
