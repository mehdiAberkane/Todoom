// What the project sheet's page shows and edits (TOD-129): the fields of each
// section (boardInfo.ts), how a draft typed in the page becomes the fields to
// write, and the sheet as Markdown for the board's export.
import type { Board, Card, CardComment } from "../types";
import { INFO_SECTIONS, QUALITY_CHECKS, SECURITY_CHECKS, type BoardInfo, type CheckState, type InfoCheck, type InfoSection } from "./boardInfo";
import { t, type Key } from "./i18n";

/** A text whose key is built from a section or field name. */
export const tk = (key: string) => t(key as Key);

/** A column of a list of items: free text, or one of the boards (kept by id). */
export interface Col {
  key: string;
  board?: boolean;
}

export type FieldSpec =
  | { key: string; kind: "line" }
  | { key: string; kind: "enum"; options: readonly string[] }
  | { key: string; kind: "bool" }
  | { key: string; kind: "list" }
  | { key: string; kind: "rows"; cols: readonly Col[] }
  | { key: string; kind: "object"; cols: readonly Col[] }
  | { key: string; kind: "checks"; names: readonly string[] };

/** The fields of each section, in the order the page shows them; the first column of rows and objects is required. */
export const SHEET_FIELDS: Record<InfoSection, readonly FieldSpec[]> = {
  identity: [
    { key: "state", kind: "enum", options: ["active", "paused", "abandoned"] },
    { key: "summary", kind: "line" },
    { key: "links", kind: "rows", cols: [{ key: "label" }, { key: "url" }] },
  ],
  tech: [
    { key: "languages", kind: "list" },
    { key: "frameworks", kind: "rows", cols: [{ key: "name" }, { key: "version" }] },
    { key: "platforms", kind: "list" },
    { key: "commands", kind: "rows", cols: [{ key: "label" }, { key: "command" }] },
  ],
  ci: [
    { key: "provider", kind: "line" },
    { key: "steps", kind: "rows", cols: [{ key: "name" }, { key: "tool" }, { key: "where" }] },
    { key: "triggers", kind: "list" },
    { key: "protectedBranch", kind: "bool" },
    { key: "autoMerge", kind: "bool" },
    { key: "release", kind: "line" },
  ],
  security: [{ key: "checks", kind: "checks", names: SECURITY_CHECKS }],
  quality: [{ key: "checks", kind: "checks", names: QUALITY_CHECKS }],
  releases: [
    { key: "latest", kind: "object", cols: [{ key: "version" }, { key: "date" }, { key: "url" }] },
    { key: "installers", kind: "list" },
  ],
  watch: [{ key: "items", kind: "list" }],
  decisions: [{ key: "items", kind: "rows", cols: [{ key: "decision" }, { key: "why" }, { key: "date" }] }],
  related: [{ key: "boards", kind: "rows", cols: [{ key: "board", board: true }, { key: "why" }] }],
};

type Row = Record<string, string>;
/** A section as typed in the page: every value a string, a list of rows, or the checks. */
export type Draft = Record<string, string | Row[] | Record<string, { state: CheckState | ""; tool: string; where: string; note: string }>>;

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The page's draft of a section, from what the sheet holds. */
export function draftOf(section: InfoSection, values: Record<string, unknown> | undefined): Draft {
  const v = values ?? {};
  const draft: Draft = { text: str(v.text) };
  for (const spec of SHEET_FIELDS[section]) {
    const value = v[spec.key];
    if (spec.kind === "line" || spec.kind === "enum") draft[spec.key] = str(value);
    else if (spec.kind === "bool") draft[spec.key] = value === true ? "yes" : value === false ? "no" : "";
    else if (spec.kind === "list") draft[spec.key] = Array.isArray(value) ? value.map(str).join("\n") : "";
    else if (spec.kind === "rows" || spec.kind === "object") {
      const items = spec.kind === "object" ? (value && typeof value === "object" ? [value] : []) : Array.isArray(value) ? value : [];
      draft[spec.key] = items.map((item) => Object.fromEntries(spec.cols.map((c) => [c.key, str((item as Record<string, unknown>)[c.key])])));
    } else {
      const checks = (value && typeof value === "object" ? value : {}) as Record<string, Partial<InfoCheck>>;
      draft[spec.key] = Object.fromEntries(
        spec.names.map((n) => [n, { state: checks[n]?.state ?? "", tool: str(checks[n]?.tool), where: str(checks[n]?.where), note: str(checks[n]?.note) }]),
      );
    }
  }
  return draft;
}

/** Keeps the filled cells of a row, trimmed; null when its first column is empty. */
function cleanRow(row: Row, cols: readonly Col[]): Row | null {
  const out: Row = {};
  for (const c of cols) {
    const value = (row[c.key] ?? "").trim();
    if (value) out[c.key] = value;
  }
  return out[cols[0].key] ? out : null;
}

/**
 * The fields to write for a draft: what was emptied is null (removed), so the
 * write keeps nothing the page no longer shows; a check with no state is removed.
 */
export function fieldsOf(section: InfoSection, draft: Draft): Record<string, unknown> {
  const text = str(draft.text).replace(/\s+$/, "");
  const fields: Record<string, unknown> = { text: text || null };
  for (const spec of SHEET_FIELDS[section]) {
    const value = draft[spec.key];
    if (spec.kind === "line" || spec.kind === "enum") fields[spec.key] = str(value).trim() || null;
    else if (spec.kind === "bool") fields[spec.key] = value === "yes" ? true : value === "no" ? false : null;
    else if (spec.kind === "list") {
      const items = str(value).split("\n").map((l) => l.trim()).filter(Boolean);
      fields[spec.key] = items.length ? items : null;
    } else if (spec.kind === "rows" || spec.kind === "object") {
      const rows = (Array.isArray(value) ? value : []).map((r) => cleanRow(r, spec.cols)).filter((r): r is Row => r !== null);
      fields[spec.key] = spec.kind === "object" ? (rows[0] ?? null) : rows.length ? rows : null;
    } else {
      const checks = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, { state: string; tool: string; where: string; note: string }>;
      fields[spec.key] = Object.fromEntries(
        spec.names.map((n) => {
          const c = checks[n];
          if (!c?.state) return [n, null];
          const extra = Object.fromEntries((["tool", "where", "note"] as const).map((k) => [k, c[k]?.trim()]).filter(([, v]) => v));
          return [n, { state: c.state, ...extra }];
        }),
      );
    }
  }
  return fields;
}

/** Whether a section holds anything to show besides when and by whom. */
export function isFilled(values: Record<string, unknown> | undefined): boolean {
  return !!values && Object.entries(values).some(([k, v]) => k !== "filledAt" && k !== "filledBy" && v !== undefined && v !== null && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length));
}

export const STATE_ICON: Record<CheckState, string> = { yes: "✓", no: "✗", unknown: "?" };

/** The sentence to give an agent so it fills the sheet. */
export const agentPrompt = (board: Board) => t("sheet.agentPrompt", { name: board.name });

/** A row as one line: its first column, then the others between dashes. */
function rowLine(row: Record<string, unknown>, cols: readonly Col[], boardName: (id: string) => string): string {
  const cells = cols.map((c) => (c.board ? boardName(str(row[c.key])) : str(row[c.key]))).filter(Boolean);
  return cells.join(" — ");
}

/** The sheet as Markdown, for the board's detailed export; "" when nothing is filled. */
export function sheetMarkdown(info: BoardInfo | undefined, boardName: (id: string) => string): string {
  if (!info) return "";
  const lines: string[] = [];
  for (const section of INFO_SECTIONS) {
    const values = info.sections[section] as Record<string, unknown> | undefined;
    if (!isFilled(values)) continue;
    lines.push(`### ${tk(`sheet.section.${section}`)}`, "");
    for (const spec of SHEET_FIELDS[section]) {
      const value = values![spec.key];
      if (value === undefined || value === null) continue;
      // The page's labels end with a colon for single values: the Markdown adds its own.
      const label = tk(`sheet.field.${spec.key}`).replace(/\s*:$/, "");
      if (spec.kind === "line") lines.push(`- ${label} : ${str(value)}`);
      else if (spec.kind === "enum") lines.push(`- ${label} : ${tk(`sheet.${spec.key}.${str(value)}`)}`);
      else if (spec.kind === "bool") lines.push(`- ${label} : ${value ? t("sheet.yes") : t("sheet.no")}`);
      else if (spec.kind === "list" && Array.isArray(value) && value.length) lines.push(`- ${label} : ${value.map(str).join(", ")}`);
      else if (spec.kind === "rows" && Array.isArray(value) && value.length) {
        lines.push(`- ${label} :`);
        for (const row of value) lines.push(`  - ${rowLine(row as Record<string, unknown>, spec.cols, boardName)}`);
      } else if (spec.kind === "object") lines.push(`- ${label} : ${rowLine(value as Record<string, unknown>, spec.cols, boardName)}`);
      else if (spec.kind === "checks") {
        for (const name of spec.names) {
          const c = (value as Record<string, InfoCheck | undefined>)[name];
          if (!c) continue;
          const extra = [c.tool, c.where && `\`${c.where}\``, c.note].filter(Boolean).join(" — ");
          lines.push(`- ${STATE_ICON[c.state]} ${tk(`sheet.check.${name}`)} : ${tk(`sheet.state.${c.state}`)}${extra ? ` (${extra})` : ""}`);
        }
      }
    }
    const text = str(values!.text).trim();
    if (text) lines.push("", text);
    lines.push("");
  }
  return lines.length ? [`## ${t("sheet.title")}`, "", ...lines].join("\n") : "";
}

/** What the board's own cards say of the project: computed, never kept in the sheet. */
export interface ProjectLife {
  /** Open cards (not archived), and how many in each column that has some. */
  open: number;
  columns: { name: string; count: number }[];
  doneThisWeek: number;
  /** Cards finished per week over the four weeks before this one, or null without them. */
  perWeek: number | null;
  /** Cards someone holds now. */
  claimed: number;
  /** The last change of a card or comment of the board. */
  lastActivity: string | null;
}

/** `weekly`: cards finished per week, oldest first, this week last (finishedPerWeek). */
export function projectLife(board: Board, cards: Card[], comments: Record<string, CardComment[] | undefined>, weekly: { count: number }[]): ProjectLife {
  const open = cards.filter((c) => !c.archivedAt);
  const columns = board.columns
    .map((col) => ({ name: col.name, count: open.filter((c) => c.columnId === col.id).length }))
    .filter((c) => c.count > 0);
  const before = weekly.slice(0, -1).slice(-4);
  let last: string | null = null;
  for (const card of cards) {
    if (card.updatedAt && (!last || card.updatedAt > last)) last = card.updatedAt;
    for (const comment of comments[card.id] ?? []) if (!last || comment.createdAt > last) last = comment.createdAt;
  }
  return {
    open: open.length,
    columns,
    doneThisWeek: weekly[weekly.length - 1]?.count ?? 0,
    perWeek: before.length ? Math.round((before.reduce((n, w) => n + w.count, 0) / before.length) * 10) / 10 : null,
    claimed: open.filter((c) => c.claimedBy).length,
    lastActivity: last,
  };
}
