// The data folder seen from outside the app: the `todoom` command and the MCP
// server both go through here, so scripts and agents follow the app's rules:
// same files, same checks, atomic writes, updatedAt that always moves forward.
// The app watches the folder and picks the changes up by itself.

import { close, closeSync, existsSync, fstat, fstatSync, fsyncSync, lstat, lstatSync, mkdirSync, open, openSync, readdir, readdirSync, readFile, readFileSync, readSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher, type Stats } from "node:fs";
import { isRestorable } from "../src/lib/dataPaths";
export { isRestorable };
import { page } from "./page";
import { randomBytes } from "node:crypto";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Attachment, Board, Card, Column, FileEntry, Label } from "../src/types";
import { boardProblem, cardProblem, isId, LIMITS, MAX_DATA_FILE_BYTES, settingsProblem, type IssueReason } from "../src/lib/validate";
import { DEFAULT_MY_WORK } from "../src/lib/myWorkView";
import { diagnose, findingText, FOLLOWERS, type Finding, type Follower } from "../src/lib/doctor";
import { parse } from "../src/lib/loadFolder";
import { cardFileId, conflictDestination, isBoardFile, isNewerFile } from "../src/lib/conflicts";
import { DEFAULT_NOTIFY_COLUMNS } from "../src/lib/notify";
import { DEFAULT_PALETTE, PALETTES } from "../src/lib/appearance";
import { attemptOf, backupAlert, DEFAULT_KEEP, healthOf, isSnapshotData, MAX_KEEP, MAX_SNAPSHOT_BYTES, MIN_KEEP, newestSnapshots, openSnapshot, parseName, snapshotName, snapshotOf, SnapshotRefused, toPrune, type SnapshotAttempt, type SnapshotKind } from "../src/lib/snapshots";
import { boardCsv, boardMarkdown } from "../src/lib/exporter";
import { ImportError, importFile, type ImportedBoard } from "../src/lib/importer";
import { ImportRefused, prepareImport, type PreparedImport } from "../src/lib/importBoard";
import { captureBoard } from "../src/lib/capture";
import { applyPatch, isSharedOnly, mergeSettings, parseLocal, settingOrigin, splitSave, type LocalSettings, type SettingOrigin } from "../src/lib/localSettings";
import type { AppSettings, BoardCategory, CustomTemplate } from "../src/types";
import { addCategory, MAX_CATEGORIES, nameProblem, removeCategory, renameCategory } from "../src/lib/categories";
import { workLeft } from "../src/lib/workLeft";
import { nextUpdatedAt, uid } from "../src/lib/ids";
import { prioritiesOf, priorityOf } from "../src/lib/priority";
import { blocksNoMore, COLUMN_ROLES, columnRole, inverseOf, isClosedColumn, isFinished, isLinkType, takeColumn, withLink, withoutLink } from "../src/lib/links";
import type { Author, CardComment, HistoryEvent, LinkType } from "../src/types";
import { archivedNumber, cleanKey, deriveKey, keyHolder, nextNumber, numberLeft, parseRef, refOf, reservedKeys, withKey } from "../src/lib/shortid";
import { purgeDate } from "../src/lib/trash";
import { capped, changesBetween, commentPath, eventsFor, historyPath, writerName } from "../src/lib/activity";
import { agentProblem, attachmentProblem, commentProblem, historyProblem } from "../src/lib/validate";
import { branchName, DEFAULT_BRANCH_FORMAT, MR_STATES, safeBranch, webUrl } from "../src/lib/dev";
import { claimLabel, mayClaim, newClaim, sameClaimant } from "../src/lib/claim";
import type { Claim } from "../src/types";
import type { MergeRequest, MergeRequestState } from "../src/types";
import { duplicateOf, mapByName } from "../src/lib/transfer";
import { attachmentFilePath, attachmentMetaPath, attachmentsDir, MAX_ATTACHMENT_BYTES, storedName } from "../src/lib/attachments";
import { archiveDir, isCold } from "../src/lib/coldStorage";
import { emptyInfo, INFO_SECTIONS, infoPath, isInfoSection, writeSection, type BoardInfo } from "../src/lib/boardInfo";
import { boardInfoProblem } from "../src/lib/validate";
import { applyTemplate, boardSetup, CARD_TEMPLATES, checkTemplates, defaultTemplate, fromSetup, MAX_TEMPLATES, putTemplate, sameName, templateOf, type CardTemplate } from "../src/lib/templates";
import "../src/lib/allTexts";
import { setLang, t } from "../src/lib/i18n";
import { parseRepo } from "../src/lib/reviews";
import { byOrder, COLUMN_SORTS, columnSort, dropPlan, orderColumn, type ColumnSort } from "../src/lib/sorting";
import { createsCycle, dependencyGraph, dependsOnIn } from "../src/lib/depGraph";
import { ACTIVITY_KINDS, activityItems, filterActivity, periodRange, PERIODS, staleClaims, writerLabel, writersOf, type ActivityKind, type Period } from "../src/lib/activityFeed";
import { agenda, dueCards, type DueCard } from "../src/lib/calendar";
import { boardMetrics, columnAverages, combined, mean, median, oldest, type OpenCard } from "../src/lib/metrics";
import { isAsleep, REPEATS, type Repeat } from "../src/lib/recurring";
import { CARD_COLORS, LABEL_COLORS, reorder, toISODate, validDue } from "../src/lib/utils";
import { acquireLock, type LockOptions, abandonedLock } from "./lock";
import { LocalTrash, TrashError } from "./localTrash";
import { TRASH_KEEP_DAYS, trashExpiry } from "../src/lib/localTrash";

export class TodoomError extends Error {}

/** What the MCP server asks before a deletion for good (TOD-150); the command typed by hand asks nothing. */
export interface DeletionGuard {
  /** The board must have been in the trash, the card archived, at least this long. */
  minAgeMs?: number;
  /** A snapshot of the data folder is made before the board is removed. */
  snapshotFirst?: boolean;
}

/** A date that can't be read counts as just now: nothing is deleted on a doubt. */
function refuseTooSoon(since: string, guard: DeletionGuard, what: string) {
  if (!guard.minAgeMs) return;
  const age = Date.now() - Date.parse(since);
  if (age >= guard.minAgeMs) return;
  const hours = Math.ceil((guard.minAgeMs - (Number.isFinite(age) ? Math.max(0, age) : 0)) / 3_600_000);
  throw new TodoomError(`${what} depuis trop peu : la suppression définitive par un agent (serveur MCP, ou commande « todoom » lancée sans terminal) attend 24 h (encore ${hours} h). Elle reste possible depuis l'application, ou par la commande tapée à la main.`);
}

/** The card changed on disk between its reading and its writing: the operation is done again on the fresh version. */
class StaleCard extends Error {}

const APP_ID = "fr.devsecopsforce.todoom";

/** The app's « board.untitled »: the command speaks French. */
const UNTITLED = "Sans nom";

/** Where the app keeps its config.json on this system. */
export function appConfigPath(): string {
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), APP_ID, "config.json");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", APP_ID, "config.json");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), APP_ID, "config.json");
}

/** The data folder: given explicitly, else TODOOM_DIR, else the one chosen in the app. */
export function findDataDir(explicit?: string): string {
  let dir = explicit || process.env.TODOOM_DIR;
  if (!dir) {
    try {
      dir = JSON.parse(readFileSync(appConfigPath(), "utf8")).data_dir ?? undefined;
    } catch {
      /* no app config on this machine */
    }
  }
  if (!dir) {
    throw new TodoomError(
      "Dossier de données introuvable : passe --dir, définis TODOOM_DIR, ou choisis le dossier dans l'application.",
    );
  }
  if (!existsSync(join(dir, "boards"))) throw new TodoomError(`Pas un dossier de données Todoom (pas de sous-dossier boards) : ${dir}`);
  return dir;
}

/** Lowercase, no accents, single spaces: "À faire" and "a  FAIRE" are the same column. */
export const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** The item named `wanted`: exact name first, then a unique name that starts with it. */
function byName<T extends { id: string; name: string }>(items: T[], wanted: string, what: string): T {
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
function mkdirUnder(root: string, dir: string) {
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

function keep(path: string, stat: string, text: string) {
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
function readJson(root: string, path: string, inChecked = false): unknown {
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
const shown = (root: string, path: string) => relative(root, path).split(sep).join("/");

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
function mustHoldLock(path: string) {
  if (!lockedWrites) throw new Error(`Écriture hors verrou : ${path}. Ajoute l'opération à la liste des opérations sous verrou (cli/store.ts).`);
}

/** Writes through a temporary file, so the app and Drive never see half a file; never past MAX_DATA_FILE_BYTES. */
function writeAtomic(root: string, path: string, data: unknown) {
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
function renameRetrying(from: string, to: string) {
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

const heldNote = (ref: string, board: Board, on: Card) => `${ref} dépend de ${refOf(board, on) ?? on.id} : elle reste en dessous.`;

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
function refusal(what: string, problem: IssueReason): string {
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
  order: number;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A shared setting the command may change (TOD-100): its key in settings.json (« a.b » inside an object). */
interface SettingDef {
  key: string;
  /** Shown when none was chosen. */
  fallback?: unknown;
  /** Shown from the stored value (a board id shown as its name). */
  show?: (v: unknown, boards: Board[]) => unknown;
  /** The value to store, checked; text accepted for the command line. */
  parse: (v: unknown, board: (name: string) => Board) => unknown;
}

const asBool = (key: string) => (v: unknown) => {
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (["on", "true", "oui", "yes", "1"].includes(s)) return true;
  if (["off", "false", "non", "no", "0"].includes(s)) return false;
  throw new TodoomError(`${key} : on ou off, pas ${String(v)}`);
};
const asChoice = (key: string, choices: string[]) => (v: unknown) => {
  const s = String(v).trim().toLowerCase();
  if (!choices.includes(s)) throw new TodoomError(`${key} : ${choices.join(", ")}, pas ${String(v)}`);
  return s;
};
const asNumber = (key: string, min: number, max: number, integer: boolean) => (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v).trim().replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) throw new TodoomError(`${key} : un nombre${integer ? " entier" : ""} de ${min} à ${max}, pas ${String(v)}`);
  return n;
};
const asList = (key: string) => (v: unknown) => {
  const list = Array.isArray(v) ? v : String(v).split(",");
  if (!list.every((x) => typeof x === "string")) throw new TodoomError(`${key} : une liste de noms`);
  return [...new Set((list as string[]).map((x) => x.trim()).filter(Boolean))];
};
const boolSetting = (key: string): SettingDef => ({ key, fallback: true, parse: asBool(key) });

/** The settings of the app's Settings page: in settings.json, shared by every computer, or in a computer's own file (TOD-121). */
const SETTINGS: SettingDef[] = [
  {
    key: "language",
    show: (v) => v ?? "system",
    // « system »: the computer's language, stored as null.
    parse: (v) => {
      const s = asChoice("language", ["fr", "en", "system"])(v);
      return s === "system" ? null : s;
    },
  },
  { key: "theme", fallback: "dark", parse: asChoice("theme", ["dark", "light", "system"]) },
  { key: "palette", fallback: DEFAULT_PALETTE, parse: asChoice("palette", PALETTES.map((p) => p.id)) },
  { key: "compact", fallback: false, parse: asBool("compact") },
  { key: "backgroundDim", fallback: 0.45, parse: asNumber("backgroundDim", 0, 0.9, false) },
  { key: "myWorkColumns", fallback: DEFAULT_MY_WORK, parse: asList("myWorkColumns") },
  boolSetting("notifications.enabled"),
  { key: "notifications.columns", fallback: DEFAULT_NOTIFY_COLUMNS, parse: asList("notifications.columns") },
  boolSetting("notifications.due"),
  boolSetting("reviewNotifications.enabled"),
  boolSetting("reviewNotifications.opened"),
  boolSetting("reviewNotifications.ciFailed"),
  boolSetting("reviewNotifications.merged"),
  boolSetting("reviewNotifications.releaseStarted"),
  boolSetting("reviewNotifications.releaseFinished"),
  {
    key: "boardTemplate",
    // simple, dev, or a board to copy (its columns, labels and context), stored as copy:<id>.
    show: (v, boards) => {
      const t = defaultTemplate(v as string | undefined, boards);
      return t.startsWith("copy:") ? `copy:${boards.find((b) => b.id === t.slice(5))?.name}` : t;
    },
    parse: (v, board) => {
      const s = String(v).trim();
      if (s === "simple" || s === "dev") return s;
      return `copy:${board(s.replace(/^copy:/, "")).id}`;
    },
  },
  { key: "snapshotKeep", fallback: DEFAULT_KEEP, parse: asNumber("snapshotKeep", MIN_KEEP, MAX_KEEP, true) },
  {
    key: "captureBoard",
    // The board quick capture and the phone's ideas go to; by name, stored by id.
    show: (v, boards) => captureBoard(boards, v as string | undefined)?.name ?? null,
    parse: (v, board) => {
      const b = board(String(v));
      if (b.archivedAt) throw new TodoomError(`Le tableau « ${b.name} » est dans la corbeille`);
      return b.id;
    },
  },
  boolSetting("readingCopy"),
  boolSetting("weeklySummary"),
  boolSetting("inbox"),
];

/** A value in settings.json by its key, « a.b » for a field of an object. */
function getPath(raw: Record<string, unknown>, key: string): unknown {
  return key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), raw);
}

/** The settings with one value changed; undefined removes it (and an object left empty). */
function setPath(raw: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const [head, ...rest] = key.split(".");
  const next = { ...raw };
  if (!rest.length) {
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next;
  }
  const inner = setPath((raw[head] as Record<string, unknown> | undefined) ?? {}, rest.join("."), value);
  if (Object.keys(inner).length) next[head] = inner;
  else delete next[head];
  return next;
}

/** A column's settings, as the app's ⋯ menu sets them (TOD-97). */
export interface ColumnSettings {
  /** manual, priority, due, created or updated. */
  sort?: string;
  /** Most cards it should hold; null: no limit. */
  limit?: number | null;
  /** Cards that stayed this many days are archived; null: never. */
  archiveAfter?: number | null;
  /** Folded to a narrow strip (true), or open (false), as the app's ⋯ › Replier does (TOD-112). */
  collapsed?: boolean;
  /** What it means (TOD-205): todo, doing, review, done, abandoned; null: read from its name again. */
  role?: string | null;
  /** Its place: just before or after this other column. */
  before?: string;
  after?: string;
}

/** The name given, trimmed, refused when empty or when another column has it (case and accents ignored). */
function freeColumnName(columns: Column[], name: string): string {
  const n = name.trim();
  if (!n) throw new TodoomError("Colonne : nom vide");
  const twin = columns.find((c) => normalize(c.name) === normalize(n));
  if (twin) throw new TodoomError(`Une colonne « ${twin.name} » existe déjà`);
  return n;
}

/** The settings to write on a column, checked: a known sort, whole numbers above 0. */
function columnPatch(settings: ColumnSettings): Partial<Column> {
  const patch: Partial<Column> = {};
  if (settings.sort !== undefined) {
    if (!COLUMN_SORTS.includes(settings.sort as ColumnSort)) throw new TodoomError(`Tri inconnu : ${settings.sort}. Choix : ${COLUMN_SORTS.join(", ")}`);
    patch.sort = settings.sort;
  }
  for (const [key, what] of [["limit", "Limite"], ["archiveAfter", "Archivage"]] as const) {
    const n = settings[key];
    if (n === undefined || n === null) continue;
    if (!Number.isInteger(n) || n < 1) throw new TodoomError(`${what} : un nombre entier au moins égal à 1 (ou rien), pas ${n}`);
    patch[key] = n;
  }
  if (settings.collapsed === true) patch.collapsed = true;
  if (settings.role !== undefined && settings.role !== null) {
    if (!(COLUMN_ROLES as readonly string[]).includes(settings.role)) throw new TodoomError(`Rôle inconnu : ${settings.role}. Choix : ${COLUMN_ROLES.join(", ")} (ou auto : d'après le nom)`);
    patch.role = settings.role;
  }
  return patch;
}

/** The columns with `column` put at the end, or just before / after the one named. */
function placed(columns: Column[], column: Column, where: { before?: string; after?: string }, find: (name: string) => Column): Column[] {
  if (where.before !== undefined && where.after !== undefined) throw new TodoomError("before ou after, pas les deux");
  const other = where.before ?? where.after;
  if (other === undefined) return [...columns, column];
  const at = columns.findIndex((c) => c.id === find(other).id) + (where.after !== undefined ? 1 : 0);
  return [...columns.slice(0, at), column, ...columns.slice(at)];
}

/** What updateBoard may change; a null or "" removes the setting. */
export interface BoardChanges {
  name?: string;
  key?: string;
  repo?: string | null;
  branchFormat?: string | null;
  /** none, propose or move. */
  onMerge?: string;
  /** The column merged cards go to, by name; "" for the board's « A verifier ». */
  mergeColumn?: string;
  /** Its category in the sidebar (TOD-203), by name; null or "" takes it out of any. */
  category?: string | null;
  /** Who works on it (TOD-208), free text; null or "" clears it. */
  workingOn?: string | null;
  /** done (the default) or review: a dependency counts as done in « A verifier ». */
  dependencyDoneAt?: string;
}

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

/**
 * Who is writing: this computer, plus the agent and conversation when given
 * (TODOOM_AGENT, TODOOM_CONVERSATION). `tool` names this program's history
 * file next to the app's: <computer>-cli.json or <computer>-mcp.json.
 */
export interface Identity {
  author: Author;
  tool: "cli" | "mcp";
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
}

/** What saveCardTemplate may set; a field left out is kept, or empty on a new template. */
export interface TemplateChanges {
  /** Renames it. */
  rename?: string;
  /** Takes the description, checklist, labels and priority of this card. */
  from?: string;
  description?: string;
  checklist?: string[];
  labels?: string[];
  priority?: string | null;
}

/** The most cards or links one batch takes (TOD-164). */
export const MAX_BATCH = 50;

/** What a search keeps besides the text; names match by their start, case and accents ignored. */
export interface SearchFilters {
  archived?: boolean;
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
/** A temporary file this old is not a write under way. */
const OLD_TMP_MS = 10 * 60_000;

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

function instant(value: string): number {
  const at = Date.parse(value);
  if (Number.isNaN(at)) throw new TodoomError(`Date invalide : ${value} (AAAA-MM-JJ, ou une date ISO)`);
  return at;
}

export function identity(tool: Identity["tool"], agent = process.env.TODOOM_AGENT): Identity {
  const conversation = process.env.TODOOM_CONVERSATION;
  return { tool, author: { host: hostname(), ...(agent ? { agent } : {}), ...(conversation ? { conversation } : {}) } };
}

export class Store {
  /** Locks held by this Store (an operation may call another one, as branch --save calls update). */
  private held = 0;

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

  private boardDir(id: string) {
    return join(this.dir, "boards", id);
  }

  private boardIds(): string[] {
    return readdirSync(join(this.dir, "boards"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(this.dir, "boards", d.name, "board.json")))
      .map((d) => d.name);
  }

  /**
   * The one board this Store may see, when it is restricted to it (`todoom mcp
   * --board`): the others are as if they didn't exist, for reading as for writing.
   */
  private scope?: string;

  /** Cards found to share their number with others, by id (TOD-151). */
  private twins = new Map<string, string[]>();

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
  private boardFile(id: string): unknown {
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

  private allBoards(includeTrashed = false): Board[] {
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
  private cardFiles(board: Board, only?: string): Map<string, { name: string; raw: Card }> {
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
  private stamp(board: Board, id: string): string | undefined {
    const found = this.cardFiles(board, id).get(id);
    if (found) return found.raw.updatedAt ?? "";
    // A file that can't be used is still there: never written over.
    const main = join(this.boardDir(board.id), "cards", `${id}.json`);
    return existsSync(main) ? ((readJson(this.dir, main) as Card).updatedAt ?? "") : undefined;
  }

  /** Puts a conflict copy away (conflictDestination): kept, no longer read (TOD-227). */
  private putAwayCopy(rel: string) {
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
  private putAwayCopies(board: Board, id: string) {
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

  private readCard(board: Board, id: string): Card {
    const found = this.cardFiles(board, id).get(id);
    if (found) return withDefaults(found.raw, board);
    // No usable file: say what is wrong with the main one.
    const raw = readJson(this.dir, join(this.boardDir(board.id), "cards", `${id}.json`));
    const problem = cardProblem(raw) ?? ((raw as Card).id !== id ? { code: "bad_field", field: "id" } : null);
    if (problem) throw new TodoomError(`Fichier de la carte ${id} invalide (${problem.code}${problem.field ? ` : ${problem.field}` : ""})`);
    return withDefaults(raw as Card, board);
  }

  /** A card of the board's archive kept apart (TOD-122), or null: absent, unreadable, or not archived. */
  private readCold(board: Board, id: string): Card | null {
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
  private followers(board: Board, kind: "comments" | "history" | "attachments", cardId: string, cold = false): string {
    return cold ? join(this.dir, archiveDir(board.id, cardId), kind) : join(this.boardDir(board.id), kind, cardId);
  }

  /**
   * Brings a card back from its board's archive with what went with it, as the app
   * does (archive.rs): what follows it first, the card last; a copy of the card
   * already on the board wins. Done again, it finishes an interrupted move.
   */
  private bringBack(board: Board, cardId: string) {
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

/** A board with everything an agent needs before taking one of its tickets. */
  boardDetail(wanted: string) {
    const b = this.board(wanted);
    return {
      id: b.id,
      name: b.name,
      key: b.key ?? null,
      trashed: !!b.archivedAt,
      description: b.description ?? "",
      repo: b.repo ?? null,
      branchFormat: b.branchFormat ?? DEFAULT_BRANCH_FORMAT,
      onMerge: { action: b.onMerge?.action ?? "propose", column: b.columns.find((c) => c.id === b.onMerge?.columnId)?.name ?? null },
      dependencyDoneAt: b.dependencyDoneAt ?? "done",
      category: this.categoryName(b),
      workingOn: b.workingOn ?? null,
      ...(b.archivedAt ? { trashedAt: b.archivedAt, purgeOn: toISODate(purgeDate(b)) } : {}),
      columns: b.columns.map((c) => c.name),
      labels: b.labels.map((l) => l.name),
      priorities: prioritiesOf(b).map((p) => p.name),
      // What the agents watching this board are doing (written by them; a stale heartbeat means stopped).
      agents: this.jsonFiles(join(this.boardDir(b.id), "agents")).filter((raw) => !agentProblem(raw)),
    };
  }

  /**
   * A new board, as the app makes one: its set-up from a template (« dev »:
   * À faire, En cours, A verifier, Terminé, Backlog and their labels; « simple »;
   * or the set-up of an existing board, given by name), its key, last in the
   * sidebar. Column names follow the interface language set in Todoom (French
   * when none). A context page or a repository given replace the template's.
   */
  createBoard(name: string, opts: { template?: string; description?: string; repo?: string } = {}) {
    const title = name.trim();
    if (!title) throw new TodoomError("Nom de tableau vide");
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : pas de nouveau tableau.");
    const boards = this.boards(true);
    if (boards.some((b) => !b.archivedAt && normalize(b.name) === normalize(title))) throw new TodoomError(`Un tableau « ${title} » existe déjà`);
    // None given: the one chosen in the settings, as in the app (TOD-204).
    const wanted = opts.template?.trim();
    const template = !wanted
      ? defaultTemplate(this.chosenBoardTemplate(), boards.filter((b) => !b.archivedAt))
      : wanted === "dev" || wanted === "simple"
        ? wanted
        : `copy:${this.board(wanted).id}`;
    let repo: string | undefined;
    if (opts.repo?.trim()) {
      if (!parseRepo(opts.repo)) throw new TodoomError(`Adresse de dépôt non reconnue : ${opts.repo} (https://github.com/propriétaire/dépôt ou https://gitlab.com/groupe/projet)`);
      repo = opts.repo.trim();
    }
    setLang(this.language());
    const setup = fromSetup(boardSetup(template, boards));
    const orders = boards.map((b) => b.order).filter((o): o is number => o !== undefined);
    const at = new Date().toISOString();
    const board: Board = {
      id: uid(),
      name: title,
      key: deriveKey(title, reservedKeys(boards)),
      ...setup,
      ...(opts.description?.trim() ? { description: opts.description.replace(/\s+$/, "") } : {}),
      ...(repo ? { repo } : {}),
      ...(orders.length ? { order: Math.max(...orders) + 1 } : {}),
      createdAt: at,
      updatedAt: at,
    };
    const problem = boardProblem(board);
    if (problem) throw new TodoomError(refusal("Tableau", problem));
    mkdirUnder(this.dir, join(this.boardDir(board.id), "cards"));
    writeAtomic(this.dir, join(this.boardDir(board.id), "board.json"), board);
    return this.boardDetail(board.id);
  }

  /** settings.json as it is: {} when there is none; an unreadable or invalid one is refused, never written over. */
  private rawSettings(): Record<string, unknown> {
    const path = join(this.dir, "settings.json");
    if (!existsSync(path)) return {};
    let raw: unknown;
    try {
      raw = readJson(this.dir, path);
    } catch (e) {
      if (e instanceof TodoomError) throw e;
      throw new TodoomError("settings.json est illisible : il n'est pas écrasé. Répare-le dans l'application (Paramètres) ou à la main.");
    }
    const problem = settingsProblem(raw);
    if (problem) throw new TodoomError(refusal("Paramètres", problem));
    return raw as Record<string, unknown>;
  }

  /**
   * This computer's own settings (TOD-121), outside the synced folder, as the app keeps
   * them: {} when it has none. An unreadable one is reported, and only written over by `reset`.
   */
  private rawLocal(): { local: LocalSettings; problem: string | null } {
    let fd: number;
    try {
      fd = openSync(this.localSettingsPath, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { local: {}, problem: null };
      throw e;
    }
    // Opened once: the size checked is the size of the file read, even if it is replaced meanwhile.
    try {
      const size = fstatSync(fd).size;
      if (size > MAX_DATA_FILE_BYTES) return { local: {}, problem: `trop gros (${(size / 1024 / 1024).toFixed(1)} Mo, au plus 5 Mo)` };
      const { local, problem } = parseLocal(readFileSync(fd, "utf8"));
      return { local, problem: problem && `${problem.code}${problem.field ? ` : ${problem.field}` : ""}` };
    } finally {
      closeSync(fd);
    }
  }

  private writeLocal(local: LocalSettings) {
    const path = this.localSettingsPath;
    const text = JSON.stringify(local, null, 2) + "\n";
    if (Buffer.byteLength(text) > MAX_DATA_FILE_BYTES) throw new TodoomError(`Refusé : le fichier dépasserait 5 Mo (${path}).`);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    rmSync(tmp, { force: true, recursive: true });
    writeFileSync(tmp, text, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, path);
  }

  /**
   * The settings as they apply on this computer, as the app's Settings page shows them
   * (TOD-100, TOD-121): each known key with its value, the default one when none was
   * chosen (`chosen` lists those set), and where it comes from (`origin`): this computer's
   * own file, the settings shared by every computer (settings.json), or the default. The
   * background image is only said to be there or not: it is chosen in the app.
   */
  settings() {
    const { backgroundFile, ...file } = this.rawSettings();
    // Its image is in a file of its own (TOD-254).
    const raw: Record<string, unknown> = { ...file, background: file.background ?? backgroundFile ?? null };
    const { local, problem } = this.rawLocal();
    const merged = mergeSettings(raw as unknown as AppSettings, local) as unknown as Record<string, unknown>;
    const boards = this.boards();
    // A key inside an object (« a.b ») comes from where its object comes from.
    const whence = (key: string): SettingOrigin => {
      const top = key.split(".")[0];
      if (settingOrigin(raw as unknown as AppSettings, local, top) === "computer") return "computer";
      const v = getPath(raw, key);
      return v !== undefined && v !== null ? "shared" : "default";
    };
    const values: Record<string, unknown> = {};
    const chosen: string[] = [];
    const origin: Record<string, SettingOrigin> = {};
    for (const s of SETTINGS) {
      const v = getPath(merged, s.key);
      origin[s.key] = whence(s.key);
      if (origin[s.key] !== "default" && v !== undefined && v !== null) chosen.push(s.key);
      values[s.key] = s.show ? s.show(v, boards) : (v ?? s.fallback);
    }
    origin.background = whence("background");
    return {
      settings: { ...values, background: merged.background ? "image" : null },
      chosen,
      origin,
      sharedOnly: SETTINGS.map((s) => s.key).filter(isSharedOnly),
      computerFile: this.localSettingsPath,
      ...(problem ? { computerFileProblem: `${problem} : ce fichier est ignoré, ce PC suit les réglages partagés` } : {}),
      updatedAt: (raw.updatedAt as string | undefined) ?? null,
    };
  }

  /**
   * Changes settings (TOD-100, TOD-121): only the known keys, each value checked as the app
   * would write it; null puts a key back to its default. Text is accepted too (on / off,
   * « a, b » for a list), for the command line. All or nothing. By default the change holds
   * for this computer only (its own file); `shared` writes settings.json, which the other
   * computers follow for what they didn't set themselves. readingCopy, weeklySummary and
   * inbox hold for the whole folder: always in settings.json. `reset` lists settings this
   * computer follows the shared ones for again.
   */
  setSettings(changes: Record<string, unknown>, opts: { shared?: boolean; reset?: string[] } = {}) {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les réglages valent pour tous les tableaux.");
    const keys = Object.keys(changes);
    const reset = opts.reset ?? [];
    const known = SETTINGS.map((x) => x.key).join(", ");
    if (!keys.length && !reset.length) throw new TodoomError(`Rien à modifier. Réglages : ${known}`);
    const raw = this.rawSettings();
    const parsed: [string, unknown][] = keys.map((key) => {
      const s = SETTINGS.find((x) => x.key === key);
      if (!s) throw new TodoomError(key === "background" ? "Le fond d'écran se choisit dans l'application." : `Réglage inconnu : ${key}. Réglages : ${known}`);
      const value = changes[key];
      return [key, value === null ? undefined : s.parse(value, (name) => this.board(name))];
    });
    const tops = reset.map((key) => {
      const top = key.split(".")[0];
      if (!SETTINGS.some((x) => x.key.split(".")[0] === top) && top !== "background") throw new TodoomError(`Réglage inconnu : ${key}. Réglages : ${known}`);
      if (isSharedOnly(top)) throw new TodoomError(`${key} vaut pour tous les ordinateurs : il n'est jamais propre à ce PC.`);
      return top;
    });
    if (opts.shared && tops.length) throw new TodoomError("reset revient aux réglages partagés pour ce PC : sans shared.");

    if (opts.shared) {
      let next: Record<string, unknown> = { background: null, backgroundDim: 0.45, language: null, ...raw };
      for (const [key, value] of parsed) next = setPath(next, key, value);
      this.writeSharedSettings(next);
      return this.settings();
    }

    // This computer's file: each change made on the settings as they apply here.
    const { local, problem } = this.rawLocal();
    if (problem && (tops.length || parsed.some(([k]) => !isSharedOnly(k.split(".")[0]))))
      throw new TodoomError(`Les réglages de ce PC (${this.localSettingsPath}) sont illisibles (${problem}) : ils ne sont pas écrasés. Répare ou supprime ce fichier, ou utilise « Tout remettre comme la base » dans l'application.`);
    const base = raw as unknown as AppSettings;
    let next = mergeSettings(base, local) as unknown as Record<string, unknown>;
    for (const [key, value] of parsed) next = setPath(next, key, value);
    const split = splitSave(base, local, next as unknown as AppSettings);
    const after = applyPatch(local, { set: split.patch.set, remove: [...split.patch.remove, ...tops] });
    const problemNext = settingsProblem({ ...mergeSettings(base, after), updatedAt: "" });
    if (problemNext) throw new TodoomError(refusal("Paramètres", problemNext));
    if (split.base) this.writeSharedSettings({ ...split.base } as unknown as Record<string, unknown>);
    if (!problem && (Object.keys(split.patch.set).length || split.patch.remove.length || tops.length)) this.writeLocal(after);
    return this.settings();
  }

  /** The template a new board starts from in the settings (this computer's, else the shared one); none if they can't be read. */
  private chosenBoardTemplate(): string | undefined {
    try {
      return mergeSettings(this.rawSettings() as unknown as AppSettings, this.rawLocal().local).boardTemplate;
    } catch {
      return undefined;
    }
  }

  /** The interface language set in Todoom (this computer's, else the shared one), French when none. */
  private language(): "fr" | "en" {
    try {
      const path = join(this.dir, "settings.json");
      const raw = (existsSync(path) ? readJson(this.dir, path) : {}) as AppSettings;
      return mergeSettings(raw, this.rawLocal().local).language === "en" ? "en" : "fr";
    } catch {
      return "fr";
    }
  }

  /** Rewrites the board's context page, keeping every other field of board.json. */
  setBoardDescription(wanted: string, text: string) {
    const board = this.board(wanted);
    this.writeBoard(board, (raw) => ({ ...raw, description: text.replace(/\s+$/, "") }));
    return this.boardDetail(board.id);
  }

  /** The board's project sheet as it is on disk: the empty one when there is none; an unreadable one is refused, never written over. */
  private readInfo(board: Board): BoardInfo {
    const path = join(this.dir, infoPath(board.id));
    if (!existsSync(path)) return emptyInfo(board.id);
    let raw: unknown;
    try {
      raw = readJson(this.dir, path);
    } catch (e) {
      if (e instanceof TodoomError) throw e;
      throw new TodoomError(`La fiche du tableau « ${board.name} » (info.json) est illisible : elle n'est pas écrasée`);
    }
    const problem = boardInfoProblem(raw);
    if (problem || (raw as BoardInfo).boardId !== board.id) throw new TodoomError(`${refusal("Fiche", problem ?? { code: "bad_field", field: "boardId" })} : info.json n'est pas écrasé`);
    return raw as BoardInfo;
  }

  /**
   * A board's project sheet (TOD-127): its context and repository from board.json,
   * then every section in the sheet's order, empty when not filled yet; the related
   * boards with their names.
   */
  boardInfo(wanted: string) {
    const board = this.board(wanted);
    const info = this.readInfo(board);
    const names = new Map(this.allBoards(true).map((b) => [b.id, b.name]));
    const sections = Object.fromEntries(
      INFO_SECTIONS.map((name) => {
        const section = { ...(info.sections[name] ?? {}) } as Record<string, unknown>;
        if (name === "related" && Array.isArray(section.boards)) {
          section.boards = (section.boards as { board: string; why?: string }[]).map((r) => ({ ...r, name: names.get(r.board) ?? null }));
        }
        return [name, section];
      }),
    );
    return {
      board: board.name,
      boardId: board.id,
      context: board.description ?? "",
      repo: board.repo ?? null,
      filled: INFO_SECTIONS.filter((name) => info.sections[name]?.filledAt),
      updatedAt: info.updatedAt ?? null,
      sections,
    };
  }

  /**
   * Writes one section of a board's project sheet: the fields given replace those
   * there, null removes one, the others are kept (`replace`: the section starts
   * empty). The section is signed and dated. Related boards are given by name.
   */
  updateBoardInfo(wanted: string, section: string, fields: Record<string, unknown>, replace = false) {
    const board = this.board(wanted);
    if (!isInfoSection(section)) throw new TodoomError(`Section inconnue : ${section}. Choix : ${INFO_SECTIONS.join(", ")}`);
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new TodoomError("Les champs de la section : un objet JSON");
    let given = fields;
    if (section === "related" && Array.isArray(fields.boards)) {
      given = {
        ...fields,
        boards: fields.boards.map((r: unknown) => {
          const item = (r && typeof r === "object" ? r : {}) as { board?: unknown; why?: unknown };
          if (typeof item.board !== "string") throw new TodoomError("related.boards : chaque élément a un « board » (nom du tableau)");
          const other = this.board(item.board);
          if (other.id === board.id) throw new TodoomError("Un tableau n'est pas lié à lui-même");
          return { board: other.id, ...(item.why !== undefined ? { why: item.why } : {}) };
        }),
      };
    }
    const before = this.readInfo(board);
    const next: BoardInfo = {
      ...writeSection(before, section, given, this.who.author, new Date().toISOString(), replace),
      updatedAt: nextUpdatedAt(before.updatedAt),
    };
    const problem = boardInfoProblem(next);
    if (problem) throw new TodoomError(refusal("Fiche", problem));
    writeAtomic(this.dir, join(this.dir, infoPath(board.id)), next);
    return this.boardInfo(board.id);
  }

  /**
   * Changes board.json as read now (under the lock), keeping every field the
   * change doesn't touch, with the app's checks and an updatedAt that moves on.
   */
  private writeBoard(board: Board, change: (raw: Board) => Board): Board {
    const path = join(this.boardDir(board.id), "board.json");
    // From the copy the app shows, if Drive left a newer one: written in board.json, it wins.
    const raw = this.boardFile(board.id) as Board;
    const next = { ...change(raw), updatedAt: nextUpdatedAt(raw.updatedAt) };
    const problem = boardProblem(next);
    if (problem) throw new TodoomError(refusal("Tableau", problem));
    writeAtomic(this.dir, path, next);
    return { ...next, columns: next.columns ?? [], labels: next.labels ?? [] };
  }

  /**
   * Changes a board's settings, as the app does (TOD-98): its name (unique among
   * the boards not in the trash), its key (cleaned as the app does, unique), its
   * repository (checked, "" removes it), its branch format ("" back to the default),
   * what happens when a PR is merged, and whether a dependency counts as done in
   * « A verifier ». Only the fields given change; nothing is written when none does.
   */
  updateBoard(wanted: string, changes: BoardChanges) {
    const board = this.board(wanted);
    const others = this.allBoards(true).filter((b) => b.id !== board.id);
    const patch: Partial<Board> = {};
    const drop: (keyof Board)[] = [];
    if (changes.name !== undefined) {
      const name = changes.name.trim();
      if (!name) throw new TodoomError("Nom de tableau vide");
      if (others.some((b) => !b.archivedAt && normalize(b.name) === normalize(name))) throw new TodoomError(`Un tableau « ${name} » existe déjà`);
      patch.name = name;
    }
    if (changes.key !== undefined) {
      const key = cleanKey(changes.key);
      if (!key) throw new TodoomError(`Clé invalide : ${changes.key} (au plus 6 lettres ou chiffres, une lettre d'abord, ex. TOD)`);
      const twin = others.find((b) => b.key?.toUpperCase() === key);
      if (twin) throw new TodoomError(`La clé ${key} est déjà celle du tableau « ${twin.name} »`);
      // Kept by the board that had it: its old short ids still lead there (TOD-277).
      const formerly = others.find((b) => reservedKeys([b]).includes(key));
      if (formerly) throw new TodoomError(`La clé ${key} est réservée : c'est une ancienne clé du tableau « ${formerly.name} », dont les anciens identifiants (${key}-12…) mènent encore à ses cartes`);
      patch.key = key;
    }
    if (changes.repo !== undefined) {
      const repo = changes.repo?.trim() ?? "";
      if (!repo) drop.push("repo");
      else if (!parseRepo(repo)) throw new TodoomError(`Adresse de dépôt non reconnue : ${repo} (https://github.com/propriétaire/dépôt ou https://gitlab.com/groupe/projet)`);
      else patch.repo = repo;
    }
    if (changes.branchFormat !== undefined) {
      // The default is not written, as in the app: the board keeps following it.
      const format = changes.branchFormat?.trim() ?? "";
      if (!format || format === DEFAULT_BRANCH_FORMAT) drop.push("branchFormat");
      else patch.branchFormat = format;
    }
    if (changes.onMerge !== undefined || changes.mergeColumn !== undefined) {
      const action = changes.onMerge ?? board.onMerge?.action ?? "propose";
      if (!["none", "propose", "move"].includes(action)) throw new TodoomError(`À la fusion : ${action} inconnu. Choix : none, propose, move`);
      let columnId = changes.mergeColumn === undefined ? board.onMerge?.columnId : undefined;
      if (changes.mergeColumn) {
        const column = this.column(board, changes.mergeColumn);
        if (isClosedColumn(column)) throw new TodoomError(`« ${column.name} » est une colonne de fin : une carte fusionnée n'y va jamais d'elle-même`);
        columnId = column.id;
      }
      // The default (offer, to « A verifier ») is not written, as in the app.
      if (action === "propose" && !columnId) drop.push("onMerge");
      else patch.onMerge = { action: action as NonNullable<Board["onMerge"]>["action"], ...(columnId ? { columnId } : {}) };
    }
    if (changes.dependencyDoneAt !== undefined) {
      if (changes.dependencyDoneAt === "review") patch.dependencyDoneAt = "review";
      else if (changes.dependencyDoneAt === "done") drop.push("dependencyDoneAt");
      else throw new TodoomError(`Dépendance faite : ${changes.dependencyDoneAt} inconnu. Choix : done, review`);
    }
    if (changes.category !== undefined) {
      if (!changes.category) drop.push("category");
      else patch.category = this.category(changes.category).id;
    }
    if (changes.workingOn !== undefined) {
      const text = (changes.workingOn ?? "").replace(/\s+/g, " ").trim();
      if (!text) drop.push("workingOn");
      else if (text.length > LIMITS.name) throw new TodoomError(`Qui travaille dessus : ${LIMITS.name} caractères au plus`);
      else patch.workingOn = text;
    }
    if (!Object.keys(patch).length && !drop.length) throw new TodoomError("Rien à modifier");
    this.writeBoard(board, (raw) => {
      // A new key keeps the one it leaves as a former key (TOD-277).
      const next: Board = patch.key ? { ...withKey(raw, patch.key), ...patch } : { ...raw, ...patch };
      for (const k of drop) delete next[k];
      return next;
    });
    return this.boardDetail(board.id);
  }

  /**
   * Puts a board just before or after another one in the sidebar, as a drag in
   * the app: usually only it is rewritten, between its new neighbours.
   */
  placeBoard(wanted: string, where: "before" | "after", otherName: string) {
    const board = this.board(wanted);
    const other = this.board(otherName);
    if (board.id === other.id) throw new TodoomError("Un tableau ne peut pas être placé par rapport à lui-même");
    if (board.archivedAt || other.archivedAt) throw new TodoomError("Un tableau de la corbeille n'a pas de place dans la liste");
    // Every board counts, even when this Store sees only one: the order is shared.
    const all = this.allBoards();
    const ids = all.map((b) => b.id).filter((id) => id !== board.id);
    ids.splice(ids.indexOf(other.id) + (where === "after" ? 1 : 0), 0, board.id);
    const byId = new Map(all.map((b) => [b.id, b]));
    for (const [id, order] of reorder(ids, board.id, (id) => byId.get(id)?.order)) {
      const b = byId.get(id);
      if (b) this.writeBoard(b, (raw) => ({ ...raw, order }));
    }
    return this.allBoards().map((b) => b.name);
  }

  /** Puts a board in the trash: hidden, restorable for TRASH_DAYS days, then deleted by the app. */
  trashBoard(wanted: string) {
    const board = this.board(wanted);
    if (!board.archivedAt) this.writeBoard(board, (raw) => ({ ...raw, archivedAt: new Date().toISOString() }));
    const trashed = this.board(board.id);
    return { ...this.boardDetail(board.id), purgeOn: toISODate(purgeDate(trashed)) };
  }

  /** Takes a board out of the trash. */
  restoreBoard(wanted: string) {
    const board = this.board(wanted, true);
    if (board.archivedAt) {
      if (this.allBoards().some((b) => b.id !== board.id && normalize(b.name) === normalize(board.name)))
        throw new TodoomError(`Un autre tableau s'appelle déjà « ${board.name} » : renomme l'un des deux d'abord.`);
      // Its key taken meanwhile by another board: it comes back with a new one, as in the app (TOD-274).
      const others = this.allBoards(true).filter((b) => b.id !== board.id);
      const taken = !!board.key && reservedKeys(others).includes(board.key.toUpperCase());
      const key = taken ? deriveKey(board.name, reservedKeys(others)) : undefined;
      this.writeBoard(board, (raw) => ({ ...raw, ...(key ? { key } : {}), archivedAt: null }));
    }
    return this.boardDetail(board.id);
  }

  /**
   * Deletes a board for good, with all its cards, comments, history and files:
   * only one already in the trash, the app's own caution.
   */
  purgeBoard(wanted: string, guard: DeletionGuard = {}) {
    const board = this.board(wanted, true);
    if (!board.archivedAt) throw new TodoomError(`Le tableau « ${board.name} » n'est pas dans la corbeille : mets-le d'abord à la corbeille (todoom board trash / trash_board).`);
    refuseTooSoon(board.archivedAt, guard, `Le tableau « ${board.name} » est à la corbeille`);
    if (guard.snapshotFirst) this.writeSnapshot("before-purge");
    const dir = this.boardDir(board.id);
    refuseLinks(this.dir, dir);
    const cards = this.cards(board).length;
    const kept = this.keepInTrash([`boards/${board.id}`], `Tableau « ${board.name} »`);
    rmSync(dir, { recursive: true, force: true });
    return { purged: board.name, id: board.id, cards, localTrash: kept };
  }

  /**
   * A board's columns in order, with how each sorts its cards (the one chosen, or
   * the one its name gives), its card limit, its automatic archiving, and how
   * many cards it holds (TOD-97).
   */
  columns(wanted: string) {
    const board = this.board(wanted);
    const cards = this.cards(board).filter((c) => !c.archivedAt && !c.wakeOn);
    return {
      board: board.name,
      columns: board.columns.map((c) => ({
        name: c.name,
        sort: columnSort(c),
        sortChosen: !!c.sort,
        limit: c.limit ?? null,
        archiveAfter: c.archiveAfter ?? null,
        collapsed: !!c.collapsed,
        role: columnRole(c),
        roleChosen: !!c.role && columnRole(c) === c.role,
        cards: cards.filter((card) => card.columnId === c.id).length,
      })),
    };
  }

  /** A new column, at the end or before / after another, with its settings: a name no other column has. */
  addColumn(wanted: string, name: string, settings: ColumnSettings = {}) {
    const board = this.board(wanted);
    if (board.archivedAt) throw new TodoomError(`Le tableau « ${board.name} » est dans la corbeille`);
    this.writeBoard(board, (raw) => {
      const columns = raw.columns ?? [];
      const column: Column = { id: uid(), name: freeColumnName(columns, name), ...columnPatch(settings) };
      return { ...raw, columns: placed(columns, column, settings, (n) => this.column({ ...raw, columns }, n)) };
    });
    return this.columns(board.id);
  }

  /**
   * Changes a column: its name, its place, its sort, its card limit, its automatic
   * archiving (null removes the last two), folded or open. Back to « by hand » from a sort, its
   * cards keep the place they had, as in the app: their order is rewritten to it.
   */
  editColumn(wanted: string, columnName: string, settings: ColumnSettings & { name?: string }) {
    const board = this.board(wanted);
    const column = this.column(board, columnName);
    const { name, ...rest } = settings;
    if (name === undefined && Object.values(rest).every((v) => v === undefined)) throw new TodoomError("Rien à modifier : nom, place, tri, limite, archivage, repliée ou ouverte, rôle");
    const patch = columnPatch(rest);
    if (patch.sort === "manual" && columnSort(column) !== "manual") {
      const cards = this.cards(board).filter((c) => c.columnId === column.id && !c.archivedAt);
      orderColumn(cards, column, board).forEach((c, i) => {
        if (c.order !== i) this.save(board, { ...c, order: i }, c);
      });
    }
    this.writeBoard(board, (raw) => {
      const columns = raw.columns ?? [];
      const current = columns.find((c) => c.id === column.id);
      if (!current) throw new TodoomError(`La colonne « ${column.name} » n'existe plus`);
      const others = columns.filter((c) => c.id !== column.id);
      const next: Column = { ...current, ...patch, ...(name !== undefined ? { name: freeColumnName(others, name) } : {}) };
      for (const k of ["limit", "archiveAfter", "role"] as const) if (rest[k] === null) delete next[k];
      if (rest.collapsed === false) delete next.collapsed;
      const moved = rest.before !== undefined || rest.after !== undefined;
      return { ...raw, columns: moved ? placed(others, next, rest, (n) => this.column({ ...raw, columns: others }, n)) : columns.map((c) => (c.id === column.id ? next : c)) };
    });
    return this.columns(board.id);
  }

  /**
   * Deletes a column, as the app does: its cards are archived, not deleted
   * (restore puts them back in the first column). A board keeps at least one
   * column. The cards go first: if one fails, the column is still there.
   */
  removeColumn(wanted: string, columnName: string) {
    const board = this.board(wanted);
    const column = this.column(board, columnName);
    if (board.columns.length <= 1) throw new TodoomError(`« ${column.name} » est la seule colonne du tableau : un tableau en garde au moins une.`);
    const at = new Date().toISOString();
    let archived = 0;
    for (const card of this.cards(board)) {
      if (card.columnId !== column.id || card.archivedAt) continue;
      this.save(board, { ...card, archivedAt: at }, card);
      archived++;
    }
    this.writeBoard(board, (raw) => ({ ...raw, columns: (raw.columns ?? []).filter((c) => c.id !== column.id) }));
    return { ...this.columns(board.id), removed: column.name, archived };
  }

  /** Whether a card's band takes its priority's color (the app's « 🏷 Étiquettes et priorités »). */
  setColorByPriority(wanted: string, on: boolean) {
    const board = this.board(wanted);
    this.writeBoard(board, (raw) => ({ ...raw, colorByPriority: on }));
    return this.labels(board.id);
  }

  /** A board's labels and priority levels (highest first), with their colors (TOD-96). */
  labels(wanted: string) {
    const b = this.board(wanted);
    const shown = (l: Label) => ({ name: l.name, color: l.color });
    return { board: b.name, labels: b.labels.map(shown), priorities: prioritiesOf(b).map(shown), colorByPriority: b.colorByPriority !== false };
  }

  /**
   * A new label, or a new priority level (the lowest), as the app adds one: a
   * name no other has (case and accents ignored), its color, else the next one
   * of the app's palette.
   */
  addLabel(wanted: string, kind: LabelKind, name: string, color?: string) {
    const board = this.board(wanted);
    this.writeBoard(board, (raw) => {
      const list = itemsOf(raw, kind);
      return withItems(raw, kind, [...list, { id: uid(), name: freeName(list, name, kind), color: color !== undefined ? colorOf(color) : nextColor(list) }]);
    });
    return this.labels(board.id);
  }

  /**
   * Renames, recolors or moves a label or a priority level. `position` counts
   * from 1, the highest priority being the first.
   */
  editLabel(wanted: string, kind: LabelKind, name: string, changes: { name?: string; color?: string; position?: number }) {
    const board = this.board(wanted);
    if (changes.name === undefined && changes.color === undefined && changes.position === undefined) throw new TodoomError("Rien à modifier : nouveau nom, couleur ou position");
    this.writeBoard(board, (raw) => {
      const list = itemsOf(raw, kind);
      const item = byName(list, name, `${KIND_NAMES[kind]} (tableau « ${board.name} »)`);
      const others = list.filter((l) => l.id !== item.id);
      const edited: Label = {
        ...item,
        ...(changes.name !== undefined ? { name: freeName(others, changes.name, kind) } : {}),
        ...(changes.color !== undefined ? { color: colorOf(changes.color) } : {}),
      };
      const at = list.findIndex((l) => l.id === item.id);
      let to = at;
      if (changes.position !== undefined) {
        if (!Number.isInteger(changes.position) || changes.position < 1 || changes.position > list.length)
          throw new TodoomError(`Position invalide : ${changes.position} (de 1 à ${list.length})`);
        to = changes.position - 1;
      }
      others.splice(to, 0, edited);
      return withItems(raw, kind, others);
    });
    return this.labels(board.id);
  }

  /**
   * Deletes a label or a priority level, given by its exact name: the cards that
   * carry it lose it (a card of that level has no priority any more), archived
   * ones too, each with its history. The cards go first: if one fails, the label
   * is still there and the command can simply be run again.
   */
  removeLabel(wanted: string, kind: LabelKind, name: string) {
    const board = this.board(wanted);
    const list = itemsOf(board, kind);
    const item = list.find((l) => normalize(l.name) === normalize(name) || l.id === name);
    if (!item) throw new TodoomError(`${KIND_NAMES[kind]} « ${name} » introuvable (nom exact, pour une suppression). Choix : ${list.map((l) => `« ${l.name} »`).join(", ") || "aucun"}`);
    let cards = 0;
    for (const card of this.cards(board)) {
      const carries = kind === "label" ? card.labels.includes(item.id) : card.priority === item.id;
      if (!carries) continue;
      const next = kind === "label" ? { ...card, labels: card.labels.filter((l) => l !== item.id) } : { ...card, priority: null };
      this.save(board, next, card);
      cards++;
    }
    this.writeBoard(board, (raw) => withItems(raw, kind, itemsOf(raw, kind).filter((l) => l.id !== item.id)));
    return { ...this.labels(board.id), removed: item.name, cards };
  }

  /**
   * The labels named that the board doesn't have yet (TOD-96), as addLabel would
   * make them; not written yet. A name that matches an existing label (or the
   * start of only one) is that label; one that matches several is still refused.
   */
  private newLabels(board: Board, names: string[]): Label[] {
    const created: Label[] = [];
    for (const n of names) {
      const w = normalize(n);
      if (!w) continue;
      const all = [...board.labels, ...created];
      if (all.some((l) => normalize(l.name).startsWith(w) || l.id === n)) continue;
      created.push({ id: uid(), name: freeName(all, n, "label"), color: nextColor(all) });
    }
    return created;
  }

  /**
   * Saves a card that uses labels just made: the card is checked first, so a
   * refused card creates no label; then the labels go into board.json, then the card.
   */
  private saveWithLabels(board: Board, created: Label[], card: Card, previous?: Card): CardView {
    if (!created.length) return this.view(this.save(board, card, previous), board);
    checkCard({ ...card, updatedAt: nextUpdatedAt(previous?.updatedAt) });
    const { board: written, labelId } = this.writeLabels(board, created);
    return this.view(this.save(written, { ...card, labels: [...new Set(card.labels.map(labelId))] }, previous), written);
  }

  /** Puts the labels just made into board.json; `labelId` gives the id a card is to take for each. */
  private writeLabels(board: Board, created: Label[]): { board: Board; labelId: (id: string) => string } {
    if (!created.length) return { board, labelId: (id) => id };
    const written = this.writeBoard(board, (raw) => {
      const list = itemsOf(raw, "label");
      // Made meanwhile by someone else under the same name: theirs is kept, the card takes it.
      const add = created.filter((c) => !list.some((l) => normalize(l.name) === normalize(c.name)));
      return withItems(raw, "label", [...list, ...add]);
    });
    const labelId = (l: string) => {
      const made = created.find((c) => c.id === l);
      return made ? (written.labels.find((w) => normalize(w.name) === normalize(made.name))?.id ?? l) : l;
    };
    return { board: written, labelId };
  }


  /** The board's key, given now (and written) if it has none yet, by the same rule as the app. */
  private ensureKey(board: Board): Board {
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
  private position(board: Board, columnId: string, where: "top" | "bottom", except?: string, cards = this.cards(board)): number {
    const orders = cards
      .filter((c) => c.columnId === columnId && !c.archivedAt && c.id !== except)
      .map((c) => c.order);
    if (!orders.length) return 0;
    return where === "top" ? Math.min(...orders) - 1 : Math.max(...orders) + 1;
  }

  private priorityId(board: Board, name: string | null | undefined): string | null {
    return name ? byName(prioritiesOf(board), name, `Priorité (tableau « ${board.name} »)`).id : null;
  }

  private labelIds(board: Board, names: string[]): string[] {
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

  /** Checks the card like the app does when loading it, then writes it. */
  private save(board: Board, card: Card, previous?: Card): Card {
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
  private record(board: Board, previous: Card | undefined, next: Card) {
    this.appendEvents(board, next, eventsFor(changesBetween(previous, next, board), this.who.author));
  }

  /** This tool's history of a card. Only a missing file starts a new one: one that can't be read is never written over. */
  private readHistory(board: Board, cardId: string) {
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

  private appendEvents(board: Board, next: Card, events: HistoryEvent[]) {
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

  private commentsIn(files: unknown[]): CardComment[] {
    return files
      .filter((raw) => !commentProblem(raw))
      .map((raw) => raw as CardComment)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** History of a card from every computer and tool, oldest first. */
  history(board: Board, cardId: string, cold = false): HistoryEvent[] {
    return this.eventsIn(this.jsonFiles(this.followers(board, "history", cardId, cold)));
  }

  private eventsIn(files: unknown[]): HistoryEvent[] {
    return files
      .filter((raw) => !historyProblem(raw))
      .flatMap((raw) => (raw as { events: HistoryEvent[] }).events)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  private jsonFiles(dir: string): unknown[] {
    return plainFolder(this.dir, dir) ? this.jsonIn(dir) : [];
  }

  /** The .json files of a folder already checked, parsed; `since`: only those written after. */
  private jsonIn(dir: string, since = 0): unknown[] {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        const path = join(dir, f);
        if (since && (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) return [];
        return this.jsonOr(path);
      });
  }

  /** A file of a folder already checked, parsed; nothing when it can't be read. */
  private jsonOr(path: string, text?: string): unknown[] {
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
  private listed = new Map<string, Map<string, Listing>>();
  private listedCards = new Map<string, Listing>();
  private listedFolder?: Listing;

  /** The caller of warm() goes on before the event loop turns: later, everything is read again. */
  private forgetSoon() {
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
  private followersOf(board: Board, kind: "comments" | "history", since = 0, whole?: Set<string>): Map<string, unknown[]> {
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

  create(boardName: string, title: string, opts: Omit<NewCard, "title"> & { createLabels?: boolean } = {}): CardView {
    const board = this.boardForNewCards(boardName);
    const created = opts.createLabels ? this.newLabels(board, opts.labels ?? []) : [];
    // Read once: on Google Drive each read of the folder costs.
    const card = this.newCard({ ...board, labels: [...board.labels, ...created] }, { ...opts, title }, this.cards(board));
    return this.saveWithLabels(board, created, card);
  }

  /** Several cards at once, under one lock, all checked before any is written (TOD-164). */
  createMany(boardName: string, wanted: NewCard[], opts: { createLabels?: boolean } = {}): CardView[] {
    batchSize(wanted);
    const board = this.boardForNewCards(boardName);
    const created = opts.createLabels ? this.newLabels(board, wanted.flatMap((w) => w.labels ?? [])) : [];
    const known = { ...board, labels: [...board.labels, ...created] };
    const onBoard = this.cards(board);
    const cards = wanted.map((w, i) =>
      inBatch(`Carte ${i + 1}`, () => {
        if (!w.title?.trim()) throw new TodoomError("Titre vide");
        const card = this.newCard(known, w, onBoard);
        checkCard(card);
        onBoard.push(card);
        return card;
      }),
    );
    const { board: written, labelId } = this.writeLabels(board, created);
    return cards.map((card) => this.view(this.save(written, { ...card, labels: [...new Set(card.labels.map(labelId))] }), written));
  }

  private boardForNewCards(boardName: string): Board {
    const found = this.board(boardName);
    if (found.archivedAt) throw new TodoomError(`Le tableau « ${found.name} » est dans la corbeille`);
    return this.ensureKey(found);
  }

  /** A new card at the bottom of its column, numbered after those of `onBoard`; not written. */
  private newCard(board: Board, wanted: NewCard, onBoard: Card[]): Card {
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
    return { ...card, description: wanted.description ?? card.description, priority: this.priorityId(board, wanted.priority) ?? card.priority };
  }

  private customTemplates(): CustomTemplate[] {
    return (this.rawSettings() as unknown as AppSettings).cardTemplates ?? [];
  }

  /** A template by name: the user's first, else a built-in one (by its id, or its name in the interface's language). */
  private cardTemplate(wanted: string): CardTemplate | CustomTemplate {
    setLang(this.language());
    const mine = this.customTemplates();
    const builtIn = CARD_TEMPLATES.find((id) => sameName(id, wanted) || sameName(t(`tpl.cardName.${id}`), wanted));
    const found = mine.find((x) => sameName(x.name, wanted)) ?? builtIn;
    if (!found) throw new TodoomError(`Modèle de carte introuvable : « ${wanted} ». Modèles : ${[...mine.map((x) => x.name), ...CARD_TEMPLATES].join(", ")}`);
    return found;
  }

  /** The card templates (TOD-192): the user's, for every board, then the three built-in ones. */
  cardTemplates() {
    setLang(this.language());
    return [
      ...this.customTemplates().map((x) => ({ name: x.name, description: x.description, checklist: x.checklist, labels: x.labels, priority: x.priority ?? null, builtIn: false })),
      ...CARD_TEMPLATES.map((id) => ({ name: id, title: t(`tpl.cardName.${id}`), description: t(`tpl.card.${id}`), builtIn: true })),
    ];
  }

  /** Creates or changes one of the user's templates; with `from`, what it doesn't say otherwise comes from that card. */
  saveCardTemplate(name: string, changes: TemplateChanges = {}) {
    this.refuseScopedTemplates();
    const templates = this.customTemplates();
    const known = templates.find((x) => sameName(x.name, name));
    const newName = (changes.rename ?? known?.name ?? name).trim();
    if (!newName) throw new TodoomError("Modèle de carte : nom vide");
    if (changes.rename !== undefined && !known) throw new TodoomError(`Modèle de carte introuvable : « ${name} ». Les modèles d'origine ne se modifient pas.`);
    if (templates.some((x) => x !== known && sameName(x.name, newName))) throw new TodoomError(`Un modèle « ${newName} » existe déjà`);
    const source = changes.from ? this.card(changes.from) : null;
    const base: CustomTemplate = source ? templateOf(source.card, source.board, newName) : (known ?? { name: newName, description: "", checklist: [], labels: [] });
    const { priority: before, ...rest } = base;
    const priority = changes.priority === undefined ? before : changes.priority?.trim() || undefined;
    const next = putTemplate(
      templates,
      {
        ...rest,
        name: newName,
        description: changes.description ?? base.description,
        checklist: changes.checklist ?? base.checklist,
        labels: changes.labels ?? base.labels,
        ...(priority ? { priority } : {}),
      },
      known?.name,
    );
    const problem = checkTemplates(next);
    if (problem) throw new TodoomError(`Modèle refusé : ${{ name: "nom vide", long: "un des textes est trop long", full: `${MAX_TEMPLATES} modèles au plus`, big: "les modèles prendraient trop de place" }[problem]}`);
    this.writeTemplates(next);
    return this.cardTemplates().find((x) => !x.builtIn && x.name === newName);
  }

  /** Deletes one of the user's templates; the cards made from it keep everything. */
  deleteCardTemplate(name: string) {
    this.refuseScopedTemplates();
    const templates = this.customTemplates();
    const found = templates.find((x) => sameName(x.name, name));
    if (!found) throw new TodoomError(`Modèle de carte introuvable : « ${name} ». Les modèles d'origine ne se suppriment pas.`);
    this.writeTemplates(templates.filter((x) => x !== found));
    return { deleted: found.name };
  }

  private refuseScopedTemplates() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les modèles de carte valent pour tous les tableaux.");
  }

  /** The categories of boards (TOD-203), in their sidebar order, from the shared settings. */
  private boardCategories(): BoardCategory[] {
    return (this.rawSettings() as unknown as AppSettings).boardCategories ?? [];
  }

  private category(wanted: string): BoardCategory {
    return byName(this.boardCategories(), wanted, "Catégorie");
  }

  /** The name of a board's category; null for none, or for one that no longer exists. */
  categoryName(board: Board): string | null {
    if (!board.category) return null;
    try {
      return this.boardCategories().find((c) => c.id === board.category)?.name ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The categories of boards (TOD-203), in the sidebar's order, each with its boards and the
   * work left on them (the number the app shows; allDone: its ✓), then the boards of none.
   */
  categories() {
    const list = this.boardCategories();
    const boards = this.boards();
    const today = toISODate(new Date());
    const shown = (b: Board) => ({ name: b.name, key: b.key ?? null, workLeft: workLeft(b, this.cards(b), today) });
    const known = new Set(list.map((c) => c.id));
    return {
      categories: list.map((c) => {
        const mine = boards.filter((b) => b.category === c.id).map(shown);
        const left = mine.reduce((n, b) => n + b.workLeft, 0);
        return { name: c.name, boards: mine, workLeft: left, allDone: mine.length > 0 && left === 0 };
      }),
      withoutCategory: boards.filter((b) => !b.category || !known.has(b.category)).map(shown),
    };
  }

  private categoryView(id: string) {
    return this.categories().categories[this.boardCategories().findIndex((c) => c.id === id)];
  }

  private refuseScopedCategories() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les catégories valent pour tous les tableaux.");
  }

  private checkCategoryName(list: BoardCategory[], name: string, exceptId?: string) {
    const problem = nameProblem(list, name, exceptId);
    if (problem === "empty") throw new TodoomError("Catégorie : nom vide");
    if (problem) throw new TodoomError(`Une catégorie « ${name.trim()} » existe déjà`);
  }

  /** A new category, last in the sidebar; the boards given go into it. */
  createCategory(name: string, opts: { boards?: string[] } = {}) {
    this.refuseScopedCategories();
    const list = this.boardCategories();
    this.checkCategoryName(list, name);
    if (list.length >= MAX_CATEGORIES) throw new TodoomError(`${MAX_CATEGORIES} catégories au plus`);
    // Every board found before anything is written.
    const boards = (opts.boards ?? []).map((n) => this.board(n));
    const id = uid();
    this.writeCategories(addCategory(list, name, id));
    for (const b of boards) this.writeBoard(b, (raw) => ({ ...raw, category: id }));
    return this.categoryView(id);
  }

  /** Renames a category, or moves it just before or after another one in the sidebar. */
  updateCategory(wanted: string, changes: { name?: string; before?: string; after?: string }) {
    this.refuseScopedCategories();
    const found = this.category(wanted);
    if (changes.before && changes.after) throw new TodoomError("before ou after, pas les deux");
    if (changes.name === undefined && !changes.before && !changes.after) throw new TodoomError("Rien à modifier");
    let list = this.boardCategories();
    if (changes.name !== undefined) {
      this.checkCategoryName(list, changes.name, found.id);
      list = renameCategory(list, found.id, changes.name);
    }
    const other = changes.before ?? changes.after;
    if (other) {
      const target = byName(list, other, "Catégorie");
      if (target.id === found.id) throw new TodoomError("Une catégorie ne peut pas être placée par rapport à elle-même");
      const moved = list.find((c) => c.id === found.id)!;
      const rest = list.filter((c) => c.id !== found.id);
      rest.splice(rest.indexOf(target) + (changes.after ? 1 : 0), 0, moved);
      list = rest;
    }
    this.writeCategories(list);
    return this.categoryView(found.id);
  }

  /** Deletes a category: its boards, trashed ones too, go back to those of none; nothing else is lost. */
  deleteCategory(wanted: string) {
    this.refuseScopedCategories();
    const found = this.category(wanted);
    const boards = this.allBoards(true).filter((b) => b.category === found.id);
    for (const b of boards)
      this.writeBoard(b, (raw) => {
        const { category: _gone, ...rest } = raw;
        return rest as Board;
      });
    this.writeCategories(removeCategory(this.boardCategories(), found.id));
    return { deleted: found.name, boards: boards.map((b) => b.name) };
  }

  private writeCategories(boardCategories: BoardCategory[]) {
    this.writeSharedSettings({ background: null, backgroundDim: 0.45, language: null, ...this.rawSettings(), boardCategories });
  }

  private writeTemplates(cardTemplates: CustomTemplate[]) {
    this.writeSharedSettings({ background: null, backgroundDim: 0.45, language: null, ...this.rawSettings(), cardTemplates });
  }

  /** Writes settings.json, as a newer version of it, checked first. */
  private writeSharedSettings(next: Record<string, unknown>) {
    const written = { ...next, updatedAt: nextUpdatedAt(this.rawSettings().updatedAt as string | undefined) };
    const problem = settingsProblem(written);
    if (problem) throw new TodoomError(refusal("Paramètres", problem));
    writeAtomic(this.dir, join(this.dir, "settings.json"), written);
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
    return where === "top" ? this.withHeldNote(view, board, column) : view;
  }

  /** Adds why a card is not where it was asked: it stays below the cards it waits on (TOD-172). */
  private withHeldNote(view: CardView, board: Board, column: Column): CardView {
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
  private keepNumber(source: Board, card: Card) {
    const left = numberLeft(source, card, this.cards(source));
    if (left !== null) this.writeBoard(source, (raw) => ({ ...raw, archivedNumber: Math.max(left, Number(raw.archivedNumber) || 0) }));
  }

  private recordMove(before: Card, source: Board, after: Card, target: Board) {
    const column = (b: Board, id: string) => b.columns.find((c) => c.id === id)?.name ?? "?";
    this.appendEvents(target, after, [
      { at: new Date().toISOString(), by: this.who.author, field: "board", from: `${source.name} / ${column(source, before.columnId)}`, to: `${target.name} / ${column(target, after.columnId)}` },
    ]);
  }

  /**
   * A move to `target` cut short (crash, folder held by Drive) leaves the card on both
   * boards: asked again, it is finished. Null when there is nothing of the kind.
   */
  private finishMove(cardId: string, found: Board, target: Board): CardView | null {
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
  private carry(from: string, to: string, history: boolean) {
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

  /** A card in a list of several boards: what tells it apart, without its description. */
  private summary(card: Card, board: Board) {
    const v = this.view(card, board);
    return { id: v.id, ref: v.ref, board: v.board, column: v.column, title: v.title, priority: v.priority, labels: v.labels, due: v.due, claimedBy: v.claimedBy ? claimLabel(v.claimedBy) : null, updatedAt: v.updatedAt };
  }

  /**
   * The cards of every board (not in the trash) holding the text in their title,
   * description, checklist or comments, and passing the filters; each board in
   * its order (TOD-70, TOD-164). `foundIn` says where the text was first met.
   */
  search(text: string, opts: SearchFilters = {}) {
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
      const comments = files ? this.commentsIn(files) : opts.archived ? this.comments(board, card.id, true) : [];
      return comments.some((c) => has(c.text)) ? "comment" : undefined;
    };
    return this.boards().flatMap((board) =>
      (opts.archived ? this.archivedCards(board) : this.cards(board))
        .filter((c) => listed(c, { archived: opts.archived }) || (!opts.archived && listed(c, { waiting: true })))
        .flatMap((card) => {
          const found = this.summary(card, board);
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
  private fileStamps(board: Board): { cards: string; comments: Map<string, string> } {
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

  private async changeIn(board: Board, folder: ReturnType<typeof watchFolder>, opts: { timeoutSeconds: number; since?: string; signal?: AbortSignal; everyMs?: number }) {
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
  private named(card: Card, board: Board) {
    return { ref: refOf(board, card) ?? card.id, board: board.name, title: card.title };
  }

  /** A card's history, one list per writer (computer and tool), as the app reads it. */
  private historyByWriter(files: unknown[]): Record<string, HistoryEvent[]> {
    const out: Record<string, HistoryEvent[]> = {};
    for (const raw of files) {
      if (historyProblem(raw)) continue;
      const file = raw as { writer: string; events: HistoryEvent[] };
      out[file.writer] = [...(out[file.writer] ?? []), ...file.events];
    }
    return out;
  }

  /** Every card, history and comment of the boards given: what the app's pages read. */
  private everything(boards: Board[], since = 0) {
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
      staleClaims: staleClaims(boards, cards, history, comments)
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
    const { all, perBoard, cycle, oldestOf } = this.figures(this.boards());
    const sum = combined(all);
    return {
      total: { open: sum.open, overdue: sum.overdue, finishedPerWeek: sum.weekly, cycleTime: cycle(sum.cycleTimes), oldestOpen: oldestOf(sum.openCards) },
      boards: perBoard,
    };
  }

  private figures(boards: Board[]) {
    const days = (ms: number | null) => (ms === null ? null : Math.round(ms / 8_640_000) / 10);
    const cycle = (times: number[]) => ({ finished: times.length, meanDays: days(mean(times)), medianDays: days(median(times)) });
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
    }));
    return { all, perBoard, cycle, oldestOf };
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

  private attachmentsOf(board: Board, card: Card, cold = false): Attachment[] {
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

  /**
   * The board as a report, as the app's export (TOD-109): Markdown (a heading per
   * column, a line per card; descriptions and checklists with `details`) or CSV
   * for a spreadsheet. Archived cards are left out, as in the app.
   */
  exportBoard(wanted: string, opts: { format?: "md" | "csv"; details?: boolean } = {}): string {
    const board = this.board(wanted);
    setLang(this.language());
    const cards = this.cards(board);
    if (opts.format === "csv") return boardCsv(board, cards);
    // The project sheet ends the detailed export, as in the app; an unreadable one is left out.
    let info: BoardInfo | undefined;
    try {
      info = opts.details ? this.readInfo(board) : undefined;
    } catch {
      info = undefined;
    }
    const names = new Map(this.allBoards(true).map((b) => [b.id, b.name]));
    return boardMarkdown(board, cards, { details: opts.details, info, boardName: (id) => names.get(id) ?? id });
  }

  /**
   * A new board from a Trello board (JSON export) or GitLab issues (CSV export or
   * JSON of the API), as the app's « Importer » (TOD-109): same reading, same
   * board. Everything is checked before the first file is written, so a refused
   * import leaves nothing behind.
   */
  importBoard(file: string, opts: { name?: string } = {}) {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : pas de nouveau tableau.");
    const text = readImportFile(file);
    setLang(this.language());
    let imported: ImportedBoard;
    try {
      imported = importFile(basename(file), text);
    } catch (e) {
      if (e instanceof ImportError) throw new TodoomError(t(`import.error.${e.message}` as "import.error.json"));
      throw e;
    }
    if (!imported.cards.length || !imported.columns.length) throw new TodoomError(t("import.error.empty"));
    const name = (opts.name ?? imported.name).trim() || basename(file);
    const boards = this.boards(true);
    if (boards.some((b) => !b.archivedAt && normalize(b.name) === normalize(name)))
      throw new TodoomError(`Un tableau « ${name} » existe déjà : choisis un autre nom (--name, ou name pour le serveur MCP)`);
    const at = new Date().toISOString();
    let made: PreparedImport;
    try {
      const key = deriveKey(name, reservedKeys(this.allBoards(true)));
      made = prepareImport(imported, boards, this.who.author, at, { name, key, archivedAt: null });
    } catch (e) {
      throw e instanceof ImportRefused ? new TodoomError(refusal("Tableau", e.reason)) : e;
    }
    const { board, cards, comments, skipped } = made;
    mkdirUnder(this.dir, join(this.boardDir(board.id), "cards"));
    writeAtomic(this.dir, join(this.boardDir(board.id), "board.json"), board);
    // As in the app, an import writes no history: the cards are born there.
    for (const card of cards) writeAtomic(this.dir, join(this.boardDir(board.id), "cards", `${card.id}.json`), card);
    for (const comment of comments) {
      const path = join(this.dir, commentPath(comment, board.id));
      mkdirUnder(this.dir, dirname(path));
      writeAtomic(this.dir, path, comment);
    }
    return {
      ...this.boardDetail(board.id),
      imported: {
        source: imported.source,
        cards: cards.length,
        comments: comments.length,
        // Said only when something was left out: Todoom couldn't have read it back.
        ...(skipped.cards.length || skipped.comments ? { skipped: { cards: skipped.cards.map((title) => title.slice(0, 60)), comments: skipped.comments } } : {}),
      },
    };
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
  private keepInTrash(paths: string[], label: string) {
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

  /** Snapshots are of the whole folder: not for a Store restricted to one board. */
  private refuseScopedSnapshot() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les instantanés valent pour tout le dossier.");
  }

  /** Everything wrong in the data folder, judged as the app does; nothing is changed (TOD-162). */
  checkFolder() {
    const { findings, data } = this.examine();
    setLang(this.language());
    const find = (id: string) => Object.values(data.cards).flat().find((c) => c.id === id);
    const board = (id: string) => data.boards.find((b) => b.id === id);
    const names = {
      board: (id: string) => board(id)?.name ?? id,
      card: (id: string) => {
        const card = find(id);
        const its = card && board(card.boardId);
        return card && its ? `${refOf(its, card) ?? card.id} « ${card.title} »` : id;
      },
    };
    return { dir: this.dir, count: findings.length, findings: findings.map((f) => ({ ...f, message: findingText(f, names) })), backups: this.backupHealth() };
  }

  private examine() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : la vérification vaut pour tout le dossier.");
    const files: FileEntry[] = [];
    const tooBig: { path: string; size: number }[] = [];
    const copies: string[] = [];
    for (const { rel, text } of this.listedFolder?.map((f) => ({ rel: shown(this.dir, f.path), text: f.text })) ?? dataFiles(this.dir).filter(checked).map((rel) => ({ rel, text: undefined }))) {
      // A copy merged as the app does is a « conflict »; the others (a comment's…) are only listed.
      if (/ \(\d{1,4}\)\.json$/.test(rel) && !conflictDestination(rel, 0)) copies.push(rel);
      const path = join(this.dir, ...rel.split("/"));
      try {
        const content = text ?? readUpTo(path, MAX_DATA_FILE_BYTES);
        if (content === null) tooBig.push({ path: rel, size: statSync(path).size });
        else files.push({ path: rel, content });
      } catch {
        /* gone meanwhile */
      }
    }
    const data = parse(files, [], tooBig);

    const followers: Follower[] = [];
    const coldIds = new Set<string>();
    const folders = (dir: string) => {
      try {
        return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && isId(e.name)).map((e) => e.name);
      } catch {
        return [];
      }
    };
    for (const boardId of folders(join(this.dir, "boards"))) {
      for (const id of folders(join(this.boardDir(boardId), "archive"))) coldIds.add(id);
      for (const folder of FOLLOWERS) {
        for (const cardId of folders(join(this.boardDir(boardId), folder))) followers.push({ folder, cardId, boardId });
      }
    }

    const findings: Finding[] = diagnose(data, { followers, coldIds });
    findings.push(...copies.map((path) => ({ kind: "copy" as const, path })));
    findings.push(...oldTemporaries(this.dir).map((path) => ({ kind: "tmp" as const, path })));
    const lock = abandonedLock(this.dir, this.lock.dir);
    if (lock) findings.push({ kind: "lock", path: lock });
    return { findings, data };
  }

  /**
   * Repairs what can be without losing anything (TOD-162): card conflict copies
   * merged (the others put away, not erased) and old temporary files removed,
   * after a snapshot. The rest stays reported.
   */
  repairFolder() {
    const { findings, data } = this.examine();
    const fixable = findings.filter((f) => f.kind === "conflict" || f.kind === "tmp");
    if (!fixable.length) return { snapshot: null, repaired: [] as string[], left: this.checkFolder().findings };
    const snapshot = this.writeSnapshot("manual").name;
    const repaired: string[] = [];
    for (const conflict of data.conflicts) {
      const [top, boardId, kind] = conflict.main.split("/");
      // A card of a board that isn't there: left for the user.
      if (top === "boards" && kind === "cards" && !data.boards.some((b) => b.id === boardId)) continue;
      if (conflict.content !== null) writeAtomic(this.dir, join(this.dir, ...conflict.main.split("/")), JSON.parse(conflict.content));
      for (const copy of conflict.copies) this.putAwayCopy(copy);
      repaired.push(conflict.main);
    }
    for (const f of findings) {
      if (f.kind !== "tmp") continue;
      rmSync(join(this.dir, ...f.path.split("/")), { force: true });
      repaired.push(f.path);
    }
    return { snapshot, repaired, left: this.checkFolder().findings };
  }

  /** Gives back a card left held or in « Agent » by an agent that stopped: free, and out of that column (TOD-162). */
  unstick(cardId: string): CardView {
    const { card, board } = this.card(cardId);
    const agent = board.columns.find((c) => normalize(c.name) === "agent");
    const stuck = !!agent && card.columnId === agent.id;
    if (!card.claimedBy && !stuck) throw new TodoomError(`${refOf(board, card) ?? card.id} n'est ni prise ni dans « Agent » : rien à débloquer`);
    let next: Card = { ...card, claimedBy: null };
    if (stuck) {
      const column = board.columns.find((c) => normalize(c.name) === "echec") ?? takeColumn(board.columns.filter((c) => c.id !== agent!.id)) ?? board.columns.find((c) => c.id !== agent!.id);
      if (column) next = { ...next, columnId: column.id, order: this.position(board, column.id, "bottom", card.id) };
    }
    return this.view(this.save(board, next, card), board);
  }

  /** What the local trash keeps (TOD-260), newest first, with the day each one leaves it. */
  localTrashList() {
    const trash = this.localTrash;
    const entries = trash.list().filter((e) => !this.scope || e.boardId === this.scope);
    return { dir: trash.dir, keepDays: TRASH_KEEP_DAYS, entries: entries.map((e) => ({ ...e, expires: trashExpiry(e.deletedAt).toISOString() })) };
  }

  /** A deletion of the local trash, as a TodoomError when it isn't there or belongs to another board than the one this Store is limited to. */
  private trashEntry(name: string) {
    try {
      const entry = this.localTrash.find(name);
      if (this.scope && entry.boardId !== this.scope) throw new TodoomError("Limité à un tableau (--board) : cette suppression est celle d'un autre tableau.");
      return entry;
    } catch (e) {
      if (e instanceof TrashError) throw new TodoomError(e.message);
      throw e;
    }
  }

  /** Puts a deletion of the local trash back in the data folder; refused when one of its files is there again. */
  localTrashRestore(name: string) {
    const entry = this.trashEntry(name);
    try {
      return this.localTrash.restore(this.dir, entry.name);
    } catch (e) {
      if (e instanceof TrashError) throw new TodoomError(e.message);
      throw e;
    }
  }

  /** Deletes for good one deletion of the local trash, or all of them (the user's « Vider »). */
  localTrashEmpty(name?: string) {
    if (name) return this.localTrash.empty(this.trashEntry(name).name);
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : vider la corbeille locale vaut pour tous les tableaux.");
    return this.localTrash.empty();
  }

  /** This computer's snapshots, newest first, as the app's Settings page lists them. */
  snapshots() {
    this.refuseScopedSnapshot();
    return { dir: this.snapshotDir, snapshots: this.snapshotList() };
  }

  private snapshotList() {
    if (!existsSync(this.snapshotDir)) return [];
    return readdirSync(this.snapshotDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".json") && isSnapshotName(e.name.slice(0, -5)))
      .map((e) => {
        const name = e.name.slice(0, -5);
        const { kind, day, time } = parseName(name);
        return { name, kind, day, time, size: lstatSync(join(this.snapshotDir, e.name)).size };
      })
      .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  }

  /**
   * Copies the data files into a new snapshot, as the app's « Faire un instantané »:
   * the board, card, comment, history and attachment descriptions, and the settings.
   * The oldest ones past the setting snapshotKeep are then removed, as in the app.
   */
  takeSnapshot(kind: Exclude<SnapshotKind, "daily"> = "manual") {
    this.refuseScopedSnapshot();
    return this.writeSnapshot(kind);
  }

  private writeSnapshot(kind: Exclude<SnapshotKind, "daily">) {
    const files: FileEntry[] = [];
    for (const rel of dataFiles(this.dir)) {
      if (!isSnapshotData(rel)) continue;
      const path = join(this.dir, ...rel.split("/"));
      try {
        const content = readUpTo(path, MAX_DATA_FILE_BYTES);
        if (content !== null) files.push({ path: rel, content }); // a bigger one is skipped by the app too
      } catch {
        /* gone meanwhile */
      }
    }
    const snapshot = snapshotOf(files, this.who.author.host);
    const content = JSON.stringify(snapshot);
    if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES) throw new TodoomError(`Instantané refusé : plus de ${MAX_SNAPSHOT_BYTES / 1024 / 1024} Mo.`);
    let name = snapshotName(kind);
    // Two in the same second (a restore right after a snapshot): the second one takes the next second.
    for (let n = 1; existsSync(join(this.snapshotDir, `${name}.json`)); n++) name = snapshotName(kind, new Date(Date.now() + n * 1000));
    mkdirSync(this.snapshotDir, { recursive: true });
    const target = join(this.snapshotDir, `${name}.json`);
    const tmp = `${target}.${process.pid}.tmp`;
    rmSync(tmp, { force: true, recursive: true });
    writeFileSync(tmp, content, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, target);
    // A dry run of its restore, read back from the disk (TOD-259): a snapshot that couldn't be put back is said now.
    this.openSnapshot(name);
    const keep = (this.settings().settings as Record<string, unknown>).snapshotKeep as number;
    for (const old of toPrune(this.snapshotList().map((s) => s.name), keep)) if (old !== name) rmSync(join(this.snapshotDir, `${old}.json`), { force: true });
    return { name, files: Object.keys(snapshot.files).length };
  }

  /**
   * Puts the data files back as in the snapshot, as the app does (TOD-109): a
   * snapshot of the current state is made first (« avant restauration »), so the
   * restore can be undone; then each file is written back, then the data files made
   * since are removed. Only Todoom data files are touched (not the presence files,
   * nor the agent's state, nor attached files themselves). The app picks it up.
   */
  /** A snapshot's text; refused over the size a restore takes. */
  private readSnapshot(name: string): string {
    const text = readUpTo(join(this.snapshotDir, `${name}.json`), MAX_SNAPSHOT_BYTES);
    if (text === null) throw new TodoomError(`Instantané refusé : au-delà de ${MAX_SNAPSHOT_BYTES / 1024 / 1024} Mo.`);
    return text;
  }

  /** A snapshot checked as a restore does it, nothing written. */
  private openSnapshot(name: string, text = this.readSnapshot(name)) {
    try {
      return openSnapshot(text);
    } catch (e) {
      if (e instanceof SnapshotRefused) throw new TodoomError(`${name} : ${e.message}`);
      throw e;
    }
  }

  /**
   * The state of this computer's backups (TOD-259): the last snapshot a restore would
   * accept, each of the newest ones tried without writing, and an alert past 48 hours
   * or when the newest one would be refused. Attached files are in no snapshot: counted.
   */
  backupHealth() {
    const names = existsSync(this.snapshotDir) ? this.snapshotList().map((s) => s.name) : [];
    const attempts: SnapshotAttempt[] = [];
    for (const name of newestSnapshots(names)) {
      const attempt = attemptOf(name, () => {
        const { createdAt, entries, skipped } = openSnapshot(this.readSnapshot(name));
        return { createdAt, files: entries.length, skipped };
      });
      attempts.push(attempt);
      if ("at" in attempt) break;
    }
    const health = healthOf(attempts);
    const attachments = this.boards(true).reduce((n, b) => {
      const dir = join(this.boardDir(b.id), "attachments");
      return n + (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && isId(e.name)).reduce((m, e) => m + readdirSync(join(dir, e.name)).filter((f) => !f.endsWith(".json")).length, 0) : 0);
    }, 0);
    return { ...health, alert: backupAlert(health), attachmentsOutside: attachments };
  }

  restoreSnapshot(name: string) {
    this.refuseScopedSnapshot();
    if (!isSnapshotName(name)) throw new TodoomError(`Nom d'instantané refusé : ${name}`);
    const path = join(this.snapshotDir, `${name}.json`);
    if (!existsSync(path)) {
      const names = this.snapshots().snapshots.map((s) => s.name);
      throw new TodoomError(`Instantané « ${name} » introuvable. Choix : ${names.join(", ") || "aucun"}`);
    }
    const text = this.readSnapshot(name);
    const { entries, skipped, all: files } = this.openSnapshot(name, text);
    const before = this.takeSnapshot("before-restore").name;
    // Written first, removed after: cut short, a restore leaves what was there.
    for (const [rel, content] of entries) {
      const target = join(this.dir, ...rel.split("/"));
      // settings.json is at the top of the data folder: no folder to make for it.
      if (rel.includes("/")) mkdirUnder(this.dir, dirname(target));
      // Written even over a file that became unreadable: that is what a restore is for.
      refuseLinks(this.dir, target);
      const tmp = `${target}.${process.pid}.tmp`;
      rmSync(tmp, { force: true, recursive: true });
      writeFileSync(tmp, content, { encoding: "utf8", flag: "wx" });
      renameSync(tmp, target);
    }
    let removed = 0;
    for (const rel of dataFiles(this.dir)) {
      // The archive kept apart is written back, never emptied (TOD-122), as in the app.
      if (!isRestorable(rel) || isCold(rel) || Object.hasOwn(files, rel)) continue;
      const target = join(this.dir, ...rel.split("/"));
      refuseLinks(this.dir, target);
      rmSync(target, { force: true });
      removed++;
    }
    return { restored: name, written: entries.length, removed, skipped, before };
  }
}

/** The biggest file imported: a Trello board with its history of actions can be a few MB. */
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

/** Where the app keeps its snapshots: Tauri's app_local_data_dir, then « snapshots ». */
export function defaultSnapshotDir(): string {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), APP_ID, "snapshots");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", APP_ID, "snapshots");
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), APP_ID, "snapshots");
}

/** A snapshot's name as the app makes it (2026-11-22, 2026-11-22_09-30-00_manual): no path in it. */
const isSnapshotName = (name: string) => name.length <= 80 && !name.startsWith(".") && /^[A-Za-z0-9_-]+$/.test(name);

/** What checkFolder reads: the archive is read on demand, put-away copies and snapshots never. */
const checked = (rel: string) => !/^boards\/[^/]+\/(archive|conflicts)\//.test(rel) && !rel.startsWith("conflicts/");

/** The files that may hold what was done since `at`: a file is written when, or after, what it tells happened. A day of margin for clocks that differ. */
export const writtenFor = (at: string) => Date.parse(at) - 24 * 3600 * 1000;

/** The .json files of the data folder, as paths with « / », links neither followed nor listed. */
function dataFiles(root: string, dir = root, out: string[] = []): string[] {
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

/**
 * Where Todoom writes its data, hence leaves temporary files: never an attachment, the phone's
 * summaries or its inbox, whose own files may well be named « ….tmp » (TOD-234).
 */
const TMP_FOLDERS = /^(|\.presence|conflicts|boards|boards\/[^/]+(\/(cards|agents|conflicts|(comments|history|archive)(\/[^/]+)?|archive\/[^/]+\/(comments|history)))?)$/;
/** The temporary names Todoom gives: « x.json.tmp » (app), « x.json.12.ab34.tmp » (command), « x.tmp » (Python agent, for an id). */
const TMP_NAME = /^([^/]+\.json(\.\d+(\.[0-9a-f]+)?)?|[A-Za-z0-9_-]{1,128})\.tmp$/;

/** The temporary files of writes that never finished, relative to the data folder. */
function oldTemporaries(root: string, dir = root, out: string[] = []): string[] {
  if (!TMP_FOLDERS.test(relative(root, dir).split(sep).join("/"))) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) oldTemporaries(root, path, out);
    else if (e.isFile() && TMP_NAME.test(e.name)) {
      try {
        if (Date.now() - statSync(path).mtimeMs > OLD_TMP_MS) out.push(relative(root, path).split(sep).join("/"));
      } catch {
        /* gone meanwhile */
      }
    }
  }
  return out;
}

/**
 * A file read as text, opened once: the size checked is the size of the file
 * read, even if it is replaced meanwhile. null when it is over `max` bytes.
 */
function readUpTo(path: string, max: number): string | null {
  const fd = openSync(path, "r");
  try {
    if (fstatSync(fd).size > max) return null;
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** A file to import, read as text: a file, not over MAX_IMPORT_BYTES, without its byte-order mark. */
function readImportFile(file: string): string {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EISDIR") throw new TodoomError(`Pas un fichier : ${file}`);
    throw new TodoomError(`Fichier introuvable : ${file}`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new TodoomError(`Pas un fichier : ${file}`);
    const tooBig = (size: number) => new TodoomError(`Fichier trop gros (${(size / 1024 / 1024).toFixed(1)} Mo, 20 Mo au plus) : ${file}`);
    if (info.size > MAX_IMPORT_BYTES) throw tooBig(info.size);
    const buffer = Buffer.alloc(MAX_IMPORT_BYTES + 1);
    let length = 0;
    for (let n; length < buffer.length && (n = readSync(fd, buffer, length, buffer.length - length, null)) > 0; ) length += n;
    if (length > MAX_IMPORT_BYTES) throw tooBig(length);
    return buffer.subarray(0, length).toString("utf8").replace(/^\uFEFF/, "");
  } finally {
    closeSync(fd);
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

// Every operation that writes goes through the lock.
for (const name of ["createBoard", "setBoardDescription", "setSettings", "addColumn", "editColumn", "removeColumn", "updateBoard", "placeBoard", "trashBoard", "restoreBoard", "purgeBoard", "setColorByPriority", "addLabel", "editLabel", "removeLabel", "create", "createMany", "update", "move", "moveToBoard", "place", "checklist", "archive", "restore", "link", "linkMany", "unlink", "claim", "release", "comment", "editComment", "branch", "deleteComment", "duplicate", "deleteCard", "attach", "detach", "importBoard", "takeSnapshot", "restoreSnapshot", "repairFolder", "unstick", "updateBoardInfo", "saveCardTemplate", "deleteCardTemplate", "createCategory", "updateCategory", "deleteCategory"] as const) {
  const operation = Store.prototype[name] as (...args: unknown[]) => unknown;
  (Store.prototype as unknown as Record<string, unknown>)[name] = function (this: Store, ...args: unknown[]) {
    return this.locked(() => operation.apply(this, args));
  };
}

/** One of the app's card colors (any case), or null: the priority's color. */
function cardColorOf(color: string | null): string | null {
  if (color === null) return null;
  const c = color.trim().toLowerCase();
  if (!CARD_COLORS.includes(c)) throw new TodoomError(`Couleur de carte invalide : ${color}. Choix : ${CARD_COLORS.join(", ")}, ou aucune`);
  return c;
}

/** The checks of a card before it is written, as the app does when loading it. */
function checkCard(card: Card) {
  if (card.due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(card.due)) throw new TodoomError(`Échéance invalide : ${card.due} (format AAAA-MM-JJ)`);
  if (!card.title.trim()) throw new TodoomError("Le titre ne peut pas être vide");
  const problem = cardProblem(card);
  if (problem) throw new TodoomError(refusal("Carte", problem));
}

/** Labels, or priority levels: same shape, same rules (TOD-96). */
export type LabelKind = "label" | "priority";

const KIND_NAMES: Record<LabelKind, string> = { label: "Étiquette", priority: "Priorité" };

/** The board's labels, or its levels (P1, P2, P3 until it changes them: the first change writes them). */
const itemsOf = (board: Board, kind: LabelKind): Label[] => (kind === "label" ? (board.labels ?? []) : prioritiesOf(board));

const withItems = (board: Board, kind: LabelKind, items: Label[]): Board =>
  kind === "label" ? { ...board, labels: items } : { ...board, priorities: items };

/** The name given, trimmed, refused when empty or when another of the list has it (case and accents ignored). */
function freeName(list: Label[], name: string, kind: LabelKind): string {
  const n = name.trim();
  if (!n) throw new TodoomError(`${KIND_NAMES[kind]} : nom vide`);
  const twin = list.find((l) => normalize(l.name) === normalize(n));
  if (twin) throw new TodoomError(`${KIND_NAMES[kind]} « ${twin.name} » existe déjà`);
  return n;
}

/** A color as #rrggbb (lowercase). */
function colorOf(color: string): string {
  const c = color.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) throw new TodoomError(`Couleur invalide : ${color} (format #rrggbb, ex. ${LABEL_COLORS[5]})`);
  return c;
}

/** The app's palette, in order: the first color no item of the list has, else round again. */
const nextColor = (list: Label[]): string =>
  LABEL_COLORS.find((c) => !list.some((l) => l.color.toLowerCase() === c)) ?? LABEL_COLORS[list.length % LABEL_COLORS.length];

const LINK_NAMES: Record<string, LinkType> = {
  "depends-on": "dependsOn",
  blocks: "blocks",
  "duplicate-of": "duplicateOf",
  "duplicated-by": "duplicatedBy",
  "relates-to": "relatesTo",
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

/** Oldest first, as numbering() in the app orders cards that share a number. */
const byAge = (a: Card, b: Card) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** A branch name to record: null when it is empty, refused when it couldn't go on a command line as it is (TOD-233). */
function branchOf(name: string | null): string | null {
  if (!name?.trim()) return null;
  const safe = safeBranch(name);
  if (!safe) throw new TodoomError("Nom de branche refusé : lettres, chiffres, « _ », « . », « / » et « - » seulement, sans tiret au début ni « .. », 255 caractères au plus.");
  return safe;
}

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

/** « month » → { every: "month" }; null or « never » stops the routine. */
function repeatOf(wanted: string | null): Card["repeat"] {
  if (wanted === null || /^(never|jamais|none|aucune?)$/i.test(wanted.trim())) return null;
  const every = wanted.trim().toLowerCase() as Repeat["every"];
  if (!REPEATS.includes(every)) throw new TodoomError(`Répétition inconnue : ${wanted} (day, week, month, ou never)`);
  return { every };
}
