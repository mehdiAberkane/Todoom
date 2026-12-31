// The data folder seen from outside the app: the `todoom` command and the MCP
// server both go through here, so scripts and agents follow the app's rules:
// same files, same checks, atomic writes, updatedAt that always moves forward.
// The app watches the folder and picks the changes up by itself.

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { boardCsv, boardMarkdown } from "../src/lib/exporter";
import { ImportError, importFile, type ImportedBoard } from "../src/lib/importer";
import { ImportRefused, prepareImport, type PreparedImport } from "../src/lib/importBoard";
import { deriveKey, reservedKeys } from "../src/lib/shortid";
import { commentPath } from "../src/lib/activity";
import type { BoardInfo } from "../src/lib/boardInfo";
import { setLang, t } from "../src/lib/i18n";
import { TodoomError, appConfigPath, mkdirUnder, normalize, refusal, writeAtomic } from "./store/base";
import { ReadingStore } from "./store/reading";

export { isRestorable } from "../src/lib/dataPaths";
export { TodoomError, appConfigPath, normalize, refuseLinks, reading, listed, type CardView, type Identity, identity, defaultSnapshotDir, writtenFor } from "./store/base";
export { type TemplateChanges } from "./store/settings";
export { type DeletionGuard, type ColumnSettings, type BoardChanges, type LabelKind } from "./store/boards";
export { type CardChanges, type NewCard, MAX_BATCH, linkType } from "./store/cards";
export { type SearchFilters, MAX_WAIT_SECONDS, watchFolder } from "./store/reading";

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

export class Store extends ReadingStore {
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
}

/** The biggest file imported: a Trello board with its history of actions can be a few MB. */
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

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

// Every operation that writes goes through the lock.
for (const name of ["createBoard", "setBoardDescription", "setSettings", "addColumn", "editColumn", "removeColumn", "updateBoard", "placeBoard", "trashBoard", "restoreBoard", "purgeBoard", "setColorByPriority", "addLabel", "editLabel", "removeLabel", "create", "createMany", "update", "move", "moveToBoard", "place", "checklist", "archive", "restore", "link", "linkMany", "unlink", "claim", "release", "handBack", "comment", "editComment", "branch", "deleteComment", "duplicate", "deleteCard", "attach", "detach", "importBoard", "takeSnapshot", "restoreSnapshot", "repairFolder", "unstick", "updateBoardInfo", "saveCardTemplate", "deleteCardTemplate", "createCategory", "updateCategory", "deleteCategory", "timer", "addTime", "removeTime"] as const) {
  const operation = Store.prototype[name] as (...args: unknown[]) => unknown;
  (Store.prototype as unknown as Record<string, unknown>)[name] = function (this: Store, ...args: unknown[]) {
    return this.locked(() => operation.apply(this, args));
  };
}
