// Boards, with their columns, labels, priority levels and project sheet.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Board, Card, Column, Label } from "../../src/types";
import { boardProblem, LIMITS, agentProblem, boardInfoProblem } from "../../src/lib/validate";
import { nextUpdatedAt, uid } from "../../src/lib/ids";
import { prioritiesOf } from "../../src/lib/priority";
import { COLUMN_ROLES, columnRole, isClosedColumn } from "../../src/lib/links";
import { cleanKey, deriveKey, reservedKeys, withKey } from "../../src/lib/shortid";
import { purgeDate } from "../../src/lib/trash";
import { DEFAULT_BRANCH_FORMAT } from "../../src/lib/dev";
import { emptyInfo, INFO_SECTIONS, infoPath, isInfoSection, writeSection, type BoardInfo } from "../../src/lib/boardInfo";
import { boardSetup, defaultTemplate, fromSetup } from "../../src/lib/templates";
import { setLang } from "../../src/lib/i18n";
import { parseSvn } from "../../src/lib/svn";
import { parsePlugin } from "../../src/lib/wpPlugin";
import { parseRepo } from "../../src/lib/reviews";
import { COLUMN_SORTS, columnSort, orderColumn, type ColumnSort } from "../../src/lib/sorting";
import { LABEL_COLORS, reorder, toISODate } from "../../src/lib/utils";
import { CardView, TodoomError, byName, checkCard, mkdirUnder, normalize, readJson, refusal, refuseLinks, writeAtomic } from "./base";
import { BackupStore } from "./backup";

/** What the MCP server asks before a deletion for good (TOD-150); the command typed by hand asks nothing. */
export interface DeletionGuard {
  /** The board must have been in the trash, the card archived, at least this long. */
  minAgeMs?: number;
  /** A snapshot of the data folder is made before the board is removed. */
  snapshotFirst?: boolean;
}

/** A date that can't be read counts as just now: nothing is deleted on a doubt. */
export function refuseTooSoon(since: string, guard: DeletionGuard, what: string) {
  if (!guard.minAgeMs) return;
  const age = Date.now() - Date.parse(since);
  if (age >= guard.minAgeMs) return;
  const hours = Math.ceil((guard.minAgeMs - (Number.isFinite(age) ? Math.max(0, age) : 0)) / 3_600_000);
  throw new TodoomError(`${what} depuis trop peu : la suppression définitive par un agent (serveur MCP, ou commande « todoom » lancée sans terminal) attend 24 h (encore ${hours} h). Elle reste possible depuis l'application, ou par la commande tapée à la main.`);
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
  /** Its plugin on WordPress.org (TOD-336): an address or a short name. */
  plugin?: string | null;
  /** Its SVN repository (TOD-340), by its https address. */
  svn?: string | null;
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

/** Boards, with their columns, labels, priority levels and project sheet. */
export abstract class BoardStore extends BackupStore {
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
      plugin: b.plugin ?? null,
      svn: b.svn ?? null,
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

  /** Rewrites the board's context page, keeping every other field of board.json. */
  setBoardDescription(wanted: string, text: string) {
    const board = this.board(wanted);
    this.writeBoard(board, (raw) => ({ ...raw, description: text.replace(/\s+$/, "") }));
    return this.boardDetail(board.id);
  }

  /** The board's project sheet as it is on disk: the empty one when there is none; an unreadable one is refused, never written over. */
  protected readInfo(board: Board): BoardInfo {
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
    if (changes.plugin !== undefined) {
      const typed = changes.plugin?.trim() ?? "";
      const plugin = parsePlugin(typed);
      if (!typed) drop.push("plugin");
      else if (!plugin) throw new TodoomError(`Plugin non reconnu : ${typed} (https://wordpress.org/plugins/nom-du-plugin/ ou son nom court)`);
      else patch.plugin = plugin;
    }
    if (changes.svn !== undefined) {
      const svn = changes.svn?.trim() ?? "";
      if (!svn) drop.push("svn");
      else if (!parseSvn(svn)) throw new TodoomError(`Dépôt SVN non reconnu : ${svn} (une adresse https, sans mot de passe)`);
      else patch.svn = svn;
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
  protected newLabels(board: Board, names: string[]): Label[] {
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
  protected saveWithLabels(board: Board, created: Label[], card: Card, previous?: Card): CardView {
    if (!created.length) return this.view(this.save(board, card, previous), board);
    checkCard({ ...card, updatedAt: nextUpdatedAt(previous?.updatedAt) });
    const { board: written, labelId } = this.writeLabels(board, created);
    return this.view(this.save(written, { ...card, labels: [...new Set(card.labels.map(labelId))] }, previous), written);
  }

  /** Puts the labels just made into board.json; `labelId` gives the id a card is to take for each. */
  protected writeLabels(board: Board, created: Label[]): { board: Board; labelId: (id: string) => string } {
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
