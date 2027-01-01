// Shape checks for the JSON files of the data folder. Scripts, the agent and
// partial Drive syncs can all write files the UI would crash on; a file that
// fails a check is reported instead of shown. Missing fields are fine (they
// get defaults); a field of the wrong type is not.
// The same format is published for scripts in schema/*.schema.json.

import { MAX_STAMP, MIN_STAMP } from "./ids";

type Check = [field: string, ok: (v: unknown) => boolean];

/**
 * The biggest data file read or written (the Rust side, the todoom command and the
 * agent use the same): a file over it is listed as ignored, never read nor
 * overwritten. Real files weigh a few KB (the biggest, settings.json with its
 * background image, 64 KB in November 2026).
 */
export const MAX_DATA_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Longest fields, far above what real cards use (in November 2026: title 119
 * characters, description 4 137, comment 5 336, board context 1 158, 5 checklist
 * items): a field past them comes from a fault, and would slow the whole board.
 */
export const LIMITS = {
  title: 500,
  text: 100_000,
  name: 200,
  branch: 255,
  url: 2_000,
  items: 500,
  itemText: 2_000,
  labels: 100,
  columns: 200,
} as const;

/** A field longer than allowed: its length, the longest of its items' given key, or 0. */
type Limit = [field: string, max: number, size: (v: unknown) => number];
const len = (v: unknown) => (typeof v === "string" || Array.isArray(v) ? v.length : 0);
const longest = (key: string) => (v: unknown) =>
  Array.isArray(v) ? Math.max(0, ...v.map((x) => (isObject(x) && typeof x[key] === "string" ? (x[key] as string).length : 0))) : 0;

const within = (...keys: string[]) => (v: unknown) =>
  isObject(v) ? Math.max(0, ...keys.map((k) => (typeof v[k] === "string" ? (v[k] as string).length : 0))) : 0;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown) => typeof v === "string";
const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isBoolean = (v: unknown) => typeof v === "boolean";
/**
 * An id as the app makes them, and the only form used in file paths: the same
 * rule as is_id on the Rust side. An id read from a synced file that isn't one
 * (« ../x ») would lead the CLI or the agent out of the data folder.
 */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
// « __proto__ », « constructor »… index an ordinary object to something that is already there (TOD-153).
export const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v) && !(v in Object.prototype);
/** A date a file may hold: text that is no date does no harm, a date out of range does. */
const isStamp = (v: unknown) => {
  if (typeof v !== "string") return false;
  const at = Date.parse(v);
  return Number.isNaN(at) ? !/^[+-]/.test(v) : at >= MIN_STAMP && at < MAX_STAMP;
};
/** A list whose items don't share an id. */
const distinct = (ok: (v: unknown) => boolean) => (v: unknown) =>
  ok(v) && (!Array.isArray(v) || new Set(v.map((x) => (x as { id?: unknown }).id)).size === v.length);
const optional = (ok: (v: unknown) => boolean) => (v: unknown) => v === undefined || ok(v);
const nullable = (ok: (v: unknown) => boolean) => (v: unknown) => v === undefined || v === null || ok(v);
const listOf = (ok: (v: unknown) => boolean) => (v: unknown) => v === undefined || (Array.isArray(v) && v.every(ok));
const shaped = (checks: Check[]) => (v: unknown) => isObject(v) && checks.every(([f, ok]) => ok(v[f]));

// A color goes into style attributes: #rrggbb (as the app's palettes and color
// picker make them) or #rgb only, so nothing else can be written there.
const isColor = (v: unknown) => isString(v) && /^#([0-9a-fA-F]{3}){1,2}$/.test(v);

const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
/** A day and a time of day, without a time zone: the reader's own clock. */
export const isMoment = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const MAX_ESTIMATE = 10_000;
export const isEstimate = (v: unknown) => typeof v === "number" && v > 0 && v <= MAX_ESTIMATE;

const CARD: Check[] = [
  ["number", optional(isNumber)],
  ["title", optional(isString)],
  ["description", optional(isString)],
  ["columnId", optional(isString)],
  ["order", optional(isNumber)],
  ["labels", listOf(isString)],
  ["priority", nullable(isString)],
  ["due", nullable(isString)],
  ["start", nullable(isDay)],
  ["estimate", nullable(isEstimate)],
  ["remindAt", nullable(isMoment)],
  ["time", listOf(shaped([["id", isString], ["start", isStamp], ["end", nullable(isStamp)], ["by", shaped([["host", isString], ["agent", optional(isString)]])], ["manual", optional((v) => v === true)]]))],
  ["checklist", distinct(listOf(shaped([["id", isString], ["text", isString], ["done", (v) => typeof v === "boolean"], ["cardId", optional(isString)]])))],
  ["links", listOf(shaped([["type", isString], ["cardId", isString]]))],
  ["branch", nullable(isString)],
  ["color", optional(nullable(isColor))],
  ["repeat", optional(nullable(shaped([["every", (v) => v === "day" || v === "week" || v === "month"]])))],
  ["wakeOn", nullable((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))],
  ["mergeRequest", nullable(shaped([["url", isString], ["state", (v) => v === "open" || v === "merged" || v === "closed"]]))],
  ["claimedBy", nullable(shaped([["host", isString], ["at", isString], ["agent", optional(isString)], ["conversation", optional(isString)]]))],
  ["archivedAt", nullable(isString)],
  ["createdAt", optional(isStamp)],
  ["updatedAt", optional(isStamp)],
];

const CARD_LIMITS: Limit[] = [
  ["title", LIMITS.title, len],
  ["description", LIMITS.text, len],
  ["labels", LIMITS.labels, len],
  ["checklist", LIMITS.items, len],
  ["checklist", LIMITS.itemText, longest("text")],
  ["links", LIMITS.items, len],
  ["time", LIMITS.items, len],
  ["branch", LIMITS.branch, len],
  ["priority", LIMITS.name, len],
  ["due", LIMITS.name, len],
  ["mergeRequest", LIMITS.url, within("url")],
  ["claimedBy", LIMITS.name, within("host", "agent", "conversation", "at")],
];

const BOARD: Check[] = [
  ["name", optional(isString)],
  ["key", optional(isString)],
  ["formerKeys", optional(listOf(isString))],
  ["description", optional(isString)],
  ["branchFormat", optional(isString)],
  ["repo", optional(isString)],
  ["plugin", optional(isString)],
  ["svn", optional(isString)],
  ["dependencyDoneAt", optional((v) => v === "review")],
  ["archivedNumber", optional((v) => typeof v === "number" && Number.isInteger(v) && v >= 0)],
  ["onMerge", optional(shaped([["action", (v) => v === "none" || v === "propose" || v === "move"], ["columnId", optional(isString)]]))],
  ["columns", distinct(listOf(shaped([["id", isString], ["name", isString], ["collapsed", optional((v) => typeof v === "boolean")], ["limit", optional(isNumber)], ["archiveAfter", optional(isNumber)], ["sort", optional(isString)], ["role", optional(isString)]])))],
  ["labels", distinct(listOf(shaped([["id", isString], ["name", isString], ["color", isColor]])))],
  ["priorities", distinct(listOf(shaped([["id", isString], ["name", isString], ["color", isColor]])))],
  ["colorByPriority", optional((v) => typeof v === "boolean")],
  ["order", optional(isNumber)],
  ["category", optional(isId)],
  ["workingOn", optional(isString)],
  ["archivedAt", nullable(isString)],
  ["createdAt", optional(isStamp)],
  ["updatedAt", optional(isStamp)],
];

// Base64 only: no quote or parenthesis can break out of the CSS url() it goes into.
const isImageDataUrl = (v: unknown) => isString(v) && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

const BOARD_LIMITS: Limit[] = [
  ["name", LIMITS.name, len],
  ["description", LIMITS.text, len],
  ["columns", LIMITS.columns, len],
  ["columns", LIMITS.name, longest("name")],
  ["labels", LIMITS.columns, len],
  ["labels", LIMITS.name, longest("name")],
  ["key", LIMITS.name, len],
  ["formerKeys", LIMITS.columns, len],
  ["formerKeys", LIMITS.name, (v) => (Array.isArray(v) ? Math.max(0, ...v.map((x) => (typeof x === "string" ? x.length : 0))) : 0)],
  ["branchFormat", LIMITS.branch, len],
  ["repo", LIMITS.url, len],
  ["plugin", LIMITS.url, len],
  ["svn", LIMITS.url, len],
  ["workingOn", LIMITS.name, len],
];

/** A card template of the user's (TOD-192): a card made from it must fit too. */
const textUpTo = (max: number, min = 0) => (v: unknown) => isString(v) && len(v) >= min && len(v) <= max;
const isTemplate = shaped([
  ["name", textUpTo(LIMITS.name, 1)],
  ["description", textUpTo(LIMITS.text)],
  ["checklist", (v) => v !== undefined && listOf(textUpTo(LIMITS.itemText))(v) && len(v) <= LIMITS.items],
  ["labels", (v) => v !== undefined && listOf(textUpTo(LIMITS.name))(v) && len(v) <= LIMITS.labels],
  ["priority", optional(textUpTo(LIMITS.name))],
]);

const SETTINGS: Check[] = [
  ["background", nullable(isImageDataUrl)],
  ["backgroundFile", optional((v) => isString(v) && /^background-[A-Za-z0-9_-]{1,128}\.json$/.test(v))],
  ["backgroundDim", optional(isNumber)],
  ["language", nullable((v) => v === "fr" || v === "en")],
  ["myWorkColumns", listOf(isString)],
  ["notifications", optional(shaped([["enabled", optional(isBoolean)], ["cards", optional(isBoolean)], ["columns", listOf(isString)], ["due", optional(isBoolean)]]))],
  ["reviewNotifications", optional(shaped([["enabled", optional(isBoolean)], ["opened", optional(isBoolean)], ["ciFailed", optional(isBoolean)], ["merged", optional(isBoolean)], ["releaseStarted", optional(isBoolean)], ["releaseFinished", optional(isBoolean)], ["pluginTopics", optional(isBoolean)]]))],
  ["boardTemplate", optional(isString)],
  ["theme", optional((v) => v === "dark" || v === "light" || v === "system")],
  // Any palette id: one written by a newer version is shown as the base one, never refused.
  ["palette", optional((v) => typeof v === "string" && /^[a-z0-9-]{1,40}$/.test(v))],
  ["compact", optional(isBoolean)],
  ["snapshotKeep", optional(isNumber)],
  ["captureBoard", optional(isString)],
  ["claimHours", optional(isNumber)],
  ["claimTodoHours", optional(isNumber)],
  ["readingCopy", optional(isBoolean)],
  ["weeklySummary", optional(isBoolean)],
  ["inbox", optional(isBoolean)],
  ["cardTemplates", (v) => listOf(isTemplate)(v) && len(v) <= LIMITS.items],
  ["boardCategories", (v) => distinct(listOf(shaped([["id", isId], ["name", textUpTo(LIMITS.name, 1)]])))(v) && len(v) <= LIMITS.columns],
  ["ciMachines", (v) => distinct(listOf(shaped([["id", textUpTo(LIMITS.name, 1)], ["name", textUpTo(LIMITS.name, 1)]])))(v) && len(v) <= LIMITS.columns],
  // What a view asks is checked loosely: a newer version's is left out by viewsFrom, it doesn't refuse the whole file.
  ["savedViews", (v) => distinct(listOf(shaped([["id", isId], ["name", textUpTo(LIMITS.name, 1)], ["boardId", nullable(isId)], ["query", optional(textUpTo(LIMITS.itemText))], ["labels", listOf(textUpTo(LIMITS.name))], ["priorities", listOf(textUpTo(LIMITS.name))]])))(v) && len(v) <= LIMITS.columns],
  ["updatedAt", optional(isStamp)],
];

const AUTHOR = shaped([
  ["host", isString],
  ["agent", optional(isString)],
  ["conversation", optional(isString)],
]);

const COMMENT: Check[] = [
  ["cardId", isId],
  ["createdAt", isString],
  ["text", isString],
  ["author", AUTHOR],
  ["editedAt", optional(isString)],
];

const ATTACHMENT: Check[] = [
  ["cardId", isId],
  ["name", isString],
  ["type", isString],
  ["size", isNumber],
  ["file", (v) => isString(v) && /^[\w-]+-[\w.-]+$/.test(v as string) && !(v as string).includes("..")],
  ["createdAt", isString],
  ["author", AUTHOR],
];

const HISTORY: Check[] = [
  ["cardId", isId],
  ["writer", isId],
  ["events", listOf(shaped([["at", isString], ["field", isString], ["by", AUTHOR], ["from", nullable(isString)], ["to", nullable(isString)]]))],
];

const AGENT: Check[] = [
  ["host", isString],
  ["agent", isString],
  ["state", (v) => v === "idle" || v === "working" || v === "stopped"],
  ["card", nullable(shaped([["id", isString], ["title", isString]]))],
  ["since", isString],
  ["heartbeat", isString],
  ["pollSeconds", optional(isNumber)],
];

// The project sheet (TOD-127, boardInfo.ts): every field optional, of the right type.
const isText = (v: unknown) => isString(v) && (v as string).length <= LIMITS.text;
const isShort = (v: unknown) => isString(v) && (v as string).length <= LIMITS.itemText;
const listMax = (ok: (v: unknown) => boolean) => (v: unknown) => listOf(ok)(v) && len(v) <= LIMITS.items;
const isCheck = shaped([
  ["state", (v) => v === "yes" || v === "no" || v === "unknown"],
  ["tool", optional(isShort)],
  ["where", optional(isShort)],
  ["note", optional(isShort)],
]);
const checksOf = (names: readonly string[]) => (v: unknown) =>
  v === undefined || (isObject(v) && Object.entries(v).every(([k, c]) => names.includes(k) && isCheck(c)));
const section = (checks: Check[]) =>
  optional(shaped([["text", optional(isText)], ["filledAt", optional(isString)], ["filledBy", optional(AUTHOR)], ...checks]));

const INFO_SECTIONS_CHECKS: Check[] = [
  ["identity", section([
    ["state", optional((v) => v === "active" || v === "paused" || v === "abandoned")],
    ["summary", optional(isShort)],
    ["links", listMax(shaped([["label", isShort], ["url", isShort]]))],
  ])],
  ["tech", section([
    ["languages", listMax(isShort)],
    ["frameworks", listMax(shaped([["name", isShort], ["version", optional(isShort)]]))],
    ["platforms", listMax(isShort)],
    ["commands", listMax(shaped([["label", isShort], ["command", isShort]]))],
  ])],
  ["ci", section([
    ["provider", optional(isShort)],
    ["steps", listMax(shaped([["name", isShort], ["tool", optional(isShort)], ["where", optional(isShort)]]))],
    ["triggers", listMax(isShort)],
    ["protectedBranch", optional(isBoolean)],
    ["autoMerge", optional(isBoolean)],
    ["release", optional(isShort)],
  ])],
  ["security", section([["checks", checksOf(["sast", "sca", "secrets", "dast", "signing", "sbom", "pinnedActions"])]])],
  ["quality", section([["checks", checksOf(["lint", "format", "types", "tests", "coverage"])]])],
  ["releases", section([
    ["latest", nullable(shaped([["version", isShort], ["date", optional(isShort)], ["url", optional(isShort)]]))],
    ["installers", listMax(isShort)],
  ])],
  ["watch", section([["items", listMax(isShort)]])],
  ["decisions", section([["items", listMax(shaped([["decision", isShort], ["why", optional(isShort)], ["date", optional(isShort)]]))]])],
  ["related", section([["boards", listMax(shaped([["board", isId], ["why", optional(isShort)]]))]])],
];

const INFO: Check[] = [
  ["boardId", isId],
  ["sections", isObject],
  ["updatedAt", optional(isStamp)],
];

/** Why a data file can't be used; the interface turns the code into a sentence. */
export interface IssueReason {
  code: "invalid_json" | "not_object" | "missing_id" | "bad_field" | "too_long" | "too_big" | "missing_board" | "unknown_column" | "not_utf8" | "settings_unread" | "info_unread" | "decided" | "gone" | "move_changed" | "two_boards";
  field?: string;
  /** too_long: the longest allowed (characters or items). */
  max?: number;
  /** too_big: the file's size in bytes. */
  size?: number;
}

function problem(raw: unknown, checks: Check[], needsId: boolean, limits: Limit[] = []): IssueReason | null {
  if (!isObject(raw)) return { code: "not_object" };
  if (needsId && (!isString(raw.id) || !raw.id)) return { code: "missing_id" };
  if (needsId && !isId(raw.id)) return { code: "bad_field", field: "id" };
  const bad = checks.find(([f, ok]) => !ok(raw[f]));
  if (bad) return { code: "bad_field", field: bad[0] };
  const over = limits.find(([f, max, size]) => size(raw[f]) > max);
  return over ? { code: "too_long", field: over[0], max: over[1] } : null;
}

/** The fields each file's check knows, top level: schema/*.schema.json must describe them all (TOD-94). */
export const KNOWN_FIELDS = {
  card: CARD.map(([f]) => f),
  board: BOARD.map(([f]) => f),
  settings: SETTINGS.map(([f]) => f),
  comment: COMMENT.map(([f]) => f),
  attachment: ATTACHMENT.map(([f]) => f),
  history: HISTORY.map(([f]) => f),
  info: INFO.map(([f]) => f),
};

/** Why a card file can't be used, or null when it is fine. */
export const cardProblem = (raw: unknown) => problem(raw, CARD, true, CARD_LIMITS);
export const boardProblem = (raw: unknown) => problem(raw, BOARD, true, BOARD_LIMITS);
/** Why the shared background image's file can't be used, or null (TOD-254). */
export const backgroundProblem = (raw: unknown) => problem(raw, [["image", isImageDataUrl]], false);
export const settingsProblem = (raw: unknown) => problem(raw, SETTINGS, false);

/**
 * Settings that hold for the whole data folder (TOD-121): only the shared settings.json has them.
 * Turned back on by one computer, two of them would turn the same phone idea into two cards.
 */
export const SHARED_ONLY_SETTINGS: readonly string[] = ["backgroundFile", "readingCopy", "weeklySummary", "inbox", "cardTemplates", "boardCategories", "ciMachines", "savedViews"];
/** The settings a computer may hold for itself, over the shared ones; null there means the default value. */
export const LOCAL_SETTINGS = SETTINGS.filter(([f]) => f !== "updatedAt" && !SHARED_ONLY_SETTINGS.includes(f)).map(
  ([f, ok]): Check => [f, (v) => v === null || ok(v)],
);
/** Why this computer's own settings file can't be used, or null. Other keys in it are ignored. */
export const localSettingsProblem = (raw: unknown) => problem(raw, LOCAL_SETTINGS, false);
export const commentProblem = (raw: unknown) => problem(raw, COMMENT, true, [["text", LIMITS.text, len]]);
export const historyProblem = (raw: unknown) => problem(raw, HISTORY, false);
export const agentProblem = (raw: unknown) => problem(raw, AGENT, false);
export const attachmentProblem = (raw: unknown) => problem(raw, ATTACHMENT, true);
/** Why a board's project sheet (info.json) can't be used; a section it doesn't know is kept, unchecked. */
export const boardInfoProblem = (raw: unknown) => {
  const why = problem(raw, INFO, false);
  if (why || !isObject(raw)) return why;
  const sections = raw.sections as Record<string, unknown>;
  const bad = INFO_SECTIONS_CHECKS.find(([f, ok]) => !ok(sections[f]));
  return bad ? { code: "bad_field" as const, field: `sections.${bad[0]}` } : null;
};
