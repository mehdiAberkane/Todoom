// A board's project sheet (TOD-127): all there is to know about the application
// the board is for, mostly filled by an agent that read its repository, and
// changed by hand. It lives in boards/<board>/info.json, apart from board.json,
// so a long sheet never conflicts on Drive with the columns and labels.
// No file is the empty sheet: a board needs none to have one.
// The board's context (board.json's description) stays where agents read it,
// and what the board's cards say of the project's life is computed, never kept.
import type { Author } from "../types";

export type CheckState = "yes" | "no" | "unknown";

/** A control looked for in the project: found (yes), looked for and absent (no), or not known. */
export interface InfoCheck {
  state: CheckState;
  /** The tool found (CodeQL, Dependabot…). */
  tool?: string;
  /** Where it was found: the file that proves it (.github/workflows/codeql.yml). */
  where?: string;
  note?: string;
}

/** What every section holds, besides its own fields. */
interface Filled {
  /** Free text, in Markdown. */
  text?: string;
  /** When and by whom the section was last written: set on each write. */
  filledAt?: string;
  filledBy?: Author;
}

export interface InfoSections {
  identity?: Filled & {
    state?: "active" | "paused" | "abandoned";
    summary?: string;
    links?: { label: string; url: string }[];
  };
  tech?: Filled & {
    languages?: string[];
    frameworks?: { name: string; version?: string }[];
    platforms?: string[];
    commands?: { label: string; command: string }[];
  };
  ci?: Filled & {
    provider?: string;
    steps?: { name: string; tool?: string; where?: string }[];
    triggers?: string[];
    protectedBranch?: boolean | null;
    autoMerge?: boolean | null;
    release?: string;
  };
  security?: Filled & { checks?: Partial<Record<SecurityCheck, InfoCheck>> };
  quality?: Filled & { checks?: Partial<Record<QualityCheck, InfoCheck>> };
  releases?: Filled & {
    latest?: { version: string; date?: string; url?: string } | null;
    installers?: string[];
  };
  /** Points to watch: known debt, traps. */
  watch?: Filled & { items?: string[] };
  decisions?: Filled & { items?: { decision: string; why?: string; date?: string }[] };
  /** The other boards sharing a base with this one, by id. */
  related?: Filled & { boards?: { board: string; why?: string }[] };
}

export type InfoSection = keyof InfoSections;

/** The sections, in the order the sheet shows them. */
export const INFO_SECTIONS = ["identity", "tech", "ci", "security", "quality", "releases", "watch", "decisions", "related"] as const satisfies readonly InfoSection[];
export const SECURITY_CHECKS = ["sast", "sca", "secrets", "dast", "signing", "sbom", "pinnedActions"] as const;
export const QUALITY_CHECKS = ["lint", "format", "types", "tests", "coverage"] as const;
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];
export type QualityCheck = (typeof QUALITY_CHECKS)[number];

/** boards/<board>/info.json. */
export interface BoardInfo {
  boardId: string;
  sections: InfoSections;
  updatedAt?: string;
}

export const infoPath = (boardId: string) => `boards/${boardId}/info.json`;

export const emptyInfo = (boardId: string): BoardInfo => ({ boardId, sections: {} });

export const isInfoSection = (s: string): s is InfoSection => (INFO_SECTIONS as readonly string[]).includes(s);

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Fields a writer never gives: set by the write itself. */
const STAMPS = ["filledAt", "filledBy"];

/**
 * A section once `fields` are written into it: each field given replaces the
 * one there, null removes it, the others stay. The controls of security and
 * quality merge one by one, so an agent can write only the one it checked.
 * `replace` starts from an empty section: a new analysis of the whole thing.
 * The caller checks the result (boardInfoProblem) before writing it.
 */
export function writeSection(
  info: BoardInfo,
  section: InfoSection,
  fields: Record<string, unknown>,
  by: Author,
  at: string,
  replace = false,
): BoardInfo {
  const before: Record<string, unknown> = replace ? {} : { ...(info.sections[section] ?? {}) };
  for (const [key, value] of Object.entries(fields)) {
    if (STAMPS.includes(key)) continue;
    if (value === null) {
      delete before[key];
    } else if (key === "checks" && isPlain(value)) {
      const checks: Record<string, unknown> = { ...(isPlain(before.checks) ? before.checks : {}) };
      for (const [name, check] of Object.entries(value)) {
        if (check === null) delete checks[name];
        else checks[name] = check;
      }
      before.checks = checks;
    } else {
      before[key] = value;
    }
  }
  return { ...info, sections: { ...info.sections, [section]: { ...before, filledAt: at, filledBy: by } } };
}
