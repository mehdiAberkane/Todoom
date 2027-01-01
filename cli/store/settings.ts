// The settings, shared and of this computer, with what settings.json holds for every board: card templates and categories.
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Board, AppSettings, BoardCategory, MachineName, CustomTemplate } from "../../src/types";
import { MAX_DATA_FILE_BYTES, settingsProblem } from "../../src/lib/validate";
import { DEFAULT_MY_WORK } from "../../src/lib/myWorkView";
import { DEFAULT_NOTIFY_COLUMNS } from "../../src/lib/notify";
import { DEFAULT_PALETTE, PALETTES } from "../../src/lib/appearance";
import { DEFAULT_KEEP, MAX_KEEP, MIN_KEEP } from "../../src/lib/snapshots";
import { STALE_CLAIM_HOURS, STALE_MAX, STALE_MIN, STALE_TODO_HOURS } from "../../src/lib/activityFeed";
import { captureBoard } from "../../src/lib/capture";
import { applyPatch, isSharedOnly, mergeSettings, parseLocal, settingOrigin, splitSave, type LocalSettings, type SettingOrigin } from "../../src/lib/localSettings";
import { addCategory, MAX_CATEGORIES, nameProblem, removeCategory, renameCategory } from "../../src/lib/categories";
import { workLeft } from "../../src/lib/workLeft";
import { nextUpdatedAt, uid } from "../../src/lib/ids";
import { CARD_TEMPLATES, checkTemplates, defaultTemplate, MAX_TEMPLATES, putTemplate, sameName, templateOf, type CardTemplate } from "../../src/lib/templates";
import { setLang, t } from "../../src/lib/i18n";
import { toISODate } from "../../src/lib/utils";
import { approvalFingerprint, approvalState, approve, checklistText, commentsToApprove, commentText, parseApprovals, revoke, type Approvals } from "../../src/lib/agentApproval";
import { refOf } from "../../src/lib/shortid";
import { FolderStore, TodoomError, byName, readBounded, readJson, refusal, writeAtomic } from "./base";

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
const boolSetting = (key: string, fallback = true): SettingDef => ({ key, fallback, parse: asBool(key) });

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
  boolSetting("notifications.cards"),
  { key: "notifications.columns", fallback: DEFAULT_NOTIFY_COLUMNS, parse: asList("notifications.columns") },
  boolSetting("notifications.due"),
  boolSetting("reviewNotifications.enabled"),
  boolSetting("reviewNotifications.opened"),
  boolSetting("reviewNotifications.ciFailed"),
  boolSetting("reviewNotifications.merged"),
  boolSetting("reviewNotifications.releaseStarted"),
  boolSetting("reviewNotifications.releaseFinished"),
  boolSetting("reviewNotifications.pluginTopics", false),
  {
    key: "boardTemplate",
    // simple, dev, or a board to copy (its columns, labels and priorities), stored as copy:<id>.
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
  { key: "claimHours", fallback: STALE_CLAIM_HOURS, parse: asNumber("claimHours", STALE_MIN, STALE_MAX, true) },
  { key: "claimTodoHours", fallback: STALE_TODO_HOURS, parse: asNumber("claimTodoHours", STALE_MIN, STALE_MAX, true) },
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

/** The settings, shared and of this computer, with what settings.json holds for every board: card templates and categories. */
export abstract class SettingsStore extends FolderStore {
  /** settings.json as it is: {} when there is none; an unreadable or invalid one is refused, never written over. */
  protected rawSettings(): Record<string, unknown> {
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
  protected rawLocal(): { local: LocalSettings; problem: string | null } {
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

  /**
   * Cards approved for the Python agent on this computer (TOD-261), next to this
   * computer's settings: out of the shared folder, so none of its writers can approve
   * a card. TODOOM_APPROVALS_FILE changes it, for the agent too.
   */
  approvalsPath = process.env.TODOOM_APPROVALS_FILE || join(dirname(this.localSettingsPath), "agent-approvals.json");

  protected readApprovals(): Approvals {
    try {
      // Too big to be ours: nothing approved, and it is never written over (writeFileSync refuses past 5 MB below).
      return parseApprovals(readBounded(this.approvalsPath, MAX_DATA_FILE_BYTES));
    } catch {
      return parseApprovals(null);
    }
  }

  private approvalsReadable() {
    try {
      const text = readBounded(this.approvalsPath, MAX_DATA_FILE_BYTES);
      if (text === null) return false;
      const raw: unknown = JSON.parse(text);
      return typeof raw === "object" && raw !== null && !Array.isArray(raw);
    } catch {
      return false;
    }
  }

  /** What the agent would see of a card: approved as it is, changed since, or not approved. */
  async approvalOf(ref: string) {
    const { card, board } = this.card(ref);
    const fingerprint = await approvalFingerprint(card, this.comments(board, card.id), board.description);
    const state = approvalState(this.readApprovals(), card.id, fingerprint);
    return { card: refOf(board, card) ?? card.id, title: card.title, state, fingerprint, approvals: this.approvalsPath, context: board.description ?? "", description: card.description, checklist: checklistText(card), comments: commentsToApprove(this.comments(board, card.id)).map(commentText) };
  }

  /**
   * Approves a card (only from the user's own terminal: see todoom.ts), or withdraws it. `shown` is
   * the fingerprint of what the user read: a card changed since, while the question waited, isn't approved.
   */
  async setApproval(ref: string, approved: boolean, shown?: string) {
    const { card, board } = this.card(ref);
    const fingerprint = await approvalFingerprint(card, this.comments(board, card.id), board.description);
    if (approved && shown !== undefined && shown !== fingerprint)
      throw new TodoomError("Pas approuvée : la carte, ses commentaires ou le contexte du tableau ont changé pendant la question. Relance la commande et relis-la.");
    const current = this.readApprovals();
    // A file there that isn't read as approvals is never written over: it may be another's.
    if (existsSync(this.approvalsPath) && !Object.keys(current.cards).length && !this.approvalsReadable())
      throw new TodoomError(`${this.approvalsPath} est illisible ou dépasse 5 Mo : il n'est pas écrasé. Répare-le ou supprime-le.`);
    const next = approved ? approve(current, card.id, fingerprint, new Date().toISOString(), refOf(board, card) ?? undefined) : revoke(current, card.id);
    const path = this.approvalsPath;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    rmSync(tmp, { force: true, recursive: true });
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    renameSync(tmp, path);
    return { card: refOf(board, card) ?? card.id, state: approved ? "approved" : "none", approvals: path };
  }

  protected writeLocal(local: LocalSettings) {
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
  protected chosenBoardTemplate(): string | undefined {
    try {
      return mergeSettings(this.rawSettings() as unknown as AppSettings, this.rawLocal().local).boardTemplate;
    } catch {
      return undefined;
    }
  }

  /** The interface language set in Todoom (this computer's, else the shared one), French when none. */
  language(): "fr" | "en" {
    try {
      const path = join(this.dir, "settings.json");
      const raw = (existsSync(path) ? readJson(this.dir, path) : {}) as AppSettings;
      return mergeSettings(raw, this.rawLocal().local).language === "en" ? "en" : "fr";
    } catch {
      return "fr";
    }
  }

  protected customTemplates(): CustomTemplate[] {
    return (this.rawSettings() as unknown as AppSettings).cardTemplates ?? [];
  }

  /** A template by name: the user's first, else a built-in one (by its id, or its name in the interface's language). */
  protected cardTemplate(wanted: string): CardTemplate | CustomTemplate {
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

  protected refuseScopedTemplates() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les modèles de carte valent pour tous les tableaux.");
  }

  /** The names the user gave to the machines of the CI/CD page (TOD-294). */
  machineNames(): MachineName[] {
    return (this.rawSettings() as unknown as AppSettings).ciMachines ?? [];
  }

  /** The categories of boards (TOD-203), in their sidebar order, from the shared settings. */
  protected boardCategories(): BoardCategory[] {
    return (this.rawSettings() as unknown as AppSettings).boardCategories ?? [];
  }

  protected category(wanted: string): BoardCategory {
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

  protected categoryView(id: string) {
    return this.categories().categories[this.boardCategories().findIndex((c) => c.id === id)];
  }

  protected refuseScopedCategories() {
    if (this.scope) throw new TodoomError("Limité à un tableau (--board) : les catégories valent pour tous les tableaux.");
  }

  protected checkCategoryName(list: BoardCategory[], name: string, exceptId?: string) {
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

  protected writeCategories(boardCategories: BoardCategory[]) {
    this.writeSharedSettings({ background: null, backgroundDim: 0.45, language: null, ...this.rawSettings(), boardCategories });
  }

  protected writeTemplates(cardTemplates: CustomTemplate[]) {
    this.writeSharedSettings({ background: null, backgroundDim: 0.45, language: null, ...this.rawSettings(), cardTemplates });
  }

  /** Writes settings.json, as a newer version of it, checked first. */
  protected writeSharedSettings(next: Record<string, unknown>) {
    const written = { ...next, updatedAt: nextUpdatedAt(this.rawSettings().updatedAt as string | undefined) };
    const problem = settingsProblem(written);
    if (problem) throw new TodoomError(refusal("Paramètres", problem));
    writeAtomic(this.dir, join(this.dir, "settings.json"), written);
  }
}

