// What gets a folder back on its feet: its check and repair, the snapshots and the local trash.
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isRestorable } from "../../src/lib/dataPaths";
import { dirname, join, relative, sep } from "node:path";
import type { Card, FileEntry } from "../../src/types";
import { isId, MAX_DATA_FILE_BYTES } from "../../src/lib/validate";
import { diagnose, findingText, FOLLOWERS, type Finding, type Follower } from "../../src/lib/doctor";
import { parse } from "../../src/lib/loadFolder";
import { conflictDestination } from "../../src/lib/conflicts";
import { attemptOf, backupAlert, checkSnapshotData, checkSnapshotFile, healthOf, isSnapshotData, MAX_SNAPSHOT_BYTES, newestSnapshots, openSnapshot, parseName, snapshotName, snapshotOf, SnapshotRefused, toPrune, type SnapshotAttempt, type SnapshotKind } from "../../src/lib/snapshots";
import { takeColumn } from "../../src/lib/links";
import { refOf } from "../../src/lib/shortid";
import { isCold } from "../../src/lib/coldStorage";
import { setLang } from "../../src/lib/i18n";
import { abandonedLock } from "../lock";
import { TrashError } from "../localTrash";
import { TRASH_KEEP_DAYS, trashExpiry } from "../../src/lib/localTrash";
import { formatBytes, mostDone, SIZE_BOUND, statsOf } from "../../src/lib/loadStats";
import { VERSION } from "../version";
import { CardView, TodoomError, checked, dataFiles, mkdirUnder, normalize, refuseLinks, shown, writeAtomic } from "./base";
import { SettingsStore } from "./settings";

/** A temporary file this old is not a write under way. */
const OLD_TMP_MS = 10 * 60_000;

/** What gets a folder back on its feet: its check and repair, the snapshots and the local trash. */
/** A snapshot's refusal (TOD-270), as the command's own. */
function refusedAsTodoom<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof SnapshotRefused) throw new TodoomError(e.message);
    throw e;
  }
}

export abstract class BackupStore extends SettingsStore {
  /** Snapshots are of the whole folder: not for a Store restricted to one board. */
  protected refuseScopedSnapshot() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les instantanés valent pour tout le dossier.");
  }

  /** Everything wrong in the data folder, judged as the app does; nothing is changed (TOD-162). */
  checkFolder() {
    const { findings, data, files, timing } = this.examine();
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
    // The folder as the app loads it (TOD-262), against TOD-114's bound.
    const stats = statsOf(files, 0);
    const load = {
      files: stats.files,
      bytes: stats.bytes,
      size: formatBytes(stats.bytes),
      underBound: stats.bytes <= SIZE_BOUND,
      bound: formatBytes(SIZE_BOUND),
      ...timing,
      boards: stats.boards.slice(0, 10).map((b) => ({ board: b.id ? names.board(b.id) : "", files: b.files, bytes: b.bytes })),
      mostDone: mostDone(data.boards, data.cards).map((d) => ({ board: d.board.name, done: d.done })),
    };
    // The command against this computer's app (TOD-263).
    const app = this.appAhead(VERSION);
    const command = { version: VERSION, ...(app ? { outdated: true, app } : {}) };
    return { dir: this.dir, count: findings.length, findings: findings.map((f) => ({ ...f, message: findingText(f, names) })), backups: this.backupHealth(), load, command };
  }

  protected examine() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : la vérification vaut pour tout le dossier.");
    const files: FileEntry[] = [];
    const tooBig: { path: string; size: number }[] = [];
    const copies: string[] = [];
    // Timed as the app's load (TOD-262): listing, reading, then reading the JSON as the app does.
    const started = performance.now();
    const listing = this.listedFolder?.map((f) => ({ rel: shown(this.dir, f.path), text: f.text })) ?? dataFiles(this.dir).filter(checked).map((rel) => ({ rel, text: undefined as string | undefined }));
    const listed = performance.now();
    for (const { rel, text } of listing) {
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
    const read = performance.now();
    const data = parse(files, [], tooBig);
    const parsed = performance.now();
    const timing = { listingMs: Math.round(listed - started), readMs: Math.round(read - listed), parseMs: Math.round(parsed - read) };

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
    return { findings, data, files, timing };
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
  protected trashEntry(name: string) {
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

  protected snapshotList() {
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

  protected writeSnapshot(kind: Exclude<SnapshotKind, "daily">) {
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
    const content = refusedAsTodoom(() => {
      checkSnapshotData(snapshot);
      const text = JSON.stringify(snapshot);
      checkSnapshotFile(Buffer.byteLength(text));
      return text;
    });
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
  protected readSnapshot(name: string): string {
    const text = readUpTo(join(this.snapshotDir, `${name}.json`), MAX_SNAPSHOT_BYTES);
    if (text === null) throw new TodoomError(`Instantané refusé : au-delà de ${MAX_SNAPSHOT_BYTES / 1024 / 1024} Mo.`);
    return text;
  }

  /** A snapshot checked as a restore does it, nothing written. */
  protected openSnapshot(name: string, text = this.readSnapshot(name)) {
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

/** A snapshot's name as the app makes it (2026-11-22, 2026-11-22_09-30-00_manual): no path in it. */
const isSnapshotName = (name: string) => name.length <= 80 && !name.startsWith(".") && /^[A-Za-z0-9_-]+$/.test(name);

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
