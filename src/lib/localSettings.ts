import type { AppSettings } from "../types";
import { LOCAL_SETTINGS, localSettingsProblem, SHARED_ONLY_SETTINGS, type IssueReason } from "./validate";

// Settings in two layers (TOD-121): the shared settings.json of the data folder, which a
// new computer follows as it is, and each computer's own file, outside the synced folder,
// with only the settings changed there. A setting reads: this computer's, else the shared
// one, else its default. A computer's file never copies the shared settings whole: what it
// doesn't hold follows the shared settings, even when they change later.

/** What a computer's own file holds: a setting's value, or null for its default value. */
export type LocalSettings = Record<string, unknown>;
export type SettingOrigin = "computer" | "shared" | "default";

/** The settings' values when nobody chose them; a setting absent here has its default when absent. */
export const SETTING_DEFAULTS: Record<string, unknown> = { background: null, backgroundDim: 0.45, language: null };

/** The settings a computer can hold for itself. */
export const LOCAL_KEYS: readonly string[] = LOCAL_SETTINGS.map(([f]) => f);
export const isSharedOnly = (key: string) => SHARED_ONLY_SETTINGS.includes(key);

/** A computer's own file read: its settings, or why it can't be used (then it is ignored, never overwritten unasked). */
export function parseLocal(text: string | null): { local: LocalSettings; problem: IssueReason | null } {
  if (text === null) return { local: {}, problem: null };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { local: {}, problem: { code: "invalid_json" } };
  }
  const problem = localSettingsProblem(raw);
  if (problem) return { local: {}, problem };
  const r = raw as Record<string, unknown>;
  return { local: Object.fromEntries(LOCAL_KEYS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])), problem: null };
}

/** The settings that apply on this computer. */
export function mergeSettings(base: AppSettings, local: LocalSettings): AppSettings {
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS, ...base };
  for (const key of LOCAL_KEYS) {
    if (local[key] === undefined) continue;
    if (local[key] !== null) out[key] = local[key];
    else if (key in SETTING_DEFAULTS) out[key] = SETTING_DEFAULTS[key];
    else delete out[key];
  }
  return out as unknown as AppSettings;
}

/** Where a setting's value on this computer comes from. */
export function settingOrigin(base: AppSettings, local: LocalSettings, key: string): SettingOrigin {
  if (LOCAL_KEYS.includes(key) && local[key] !== undefined) return "computer";
  return (base as unknown as Record<string, unknown>)[key] !== undefined ? "shared" : "default";
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Changes to a computer's file: settings it now holds, and settings that follow the shared ones again. */
export interface LocalPatch {
  set: LocalSettings;
  remove: string[];
}

export const applyPatch = (local: LocalSettings, patch: LocalPatch): LocalSettings => {
  const out = { ...local, ...patch.set };
  for (const key of patch.remove) delete out[key];
  return out;
};

/**
 * Where a change made on this computer goes: the shared settings for those that hold for the
 * whole folder (null when they don't change), this computer's file for the others. A setting
 * put back to the shared value follows the shared settings again.
 */
export function splitSave(base: AppSettings, local: LocalSettings, next: AppSettings): { base: AppSettings | null; patch: LocalPatch } {
  const before = mergeSettings(base, local) as unknown as Record<string, unknown>;
  const shared = mergeSettings(base, {}) as unknown as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  const patch: LocalPatch = { set: {}, remove: [] };
  let newBase: Record<string, unknown> | null = null;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === "updatedAt" || same(before[key], after[key])) continue;
    if (isSharedOnly(key)) newBase = { ...(newBase ?? base), [key]: after[key] };
    else if (!LOCAL_KEYS.includes(key)) continue;
    else if (same(shared[key], after[key])) patch.remove.push(key);
    else patch.set[key] = after[key] === undefined ? null : after[key];
  }
  return { base: newBase as unknown as AppSettings | null, patch };
}

/** « Faire de mes réglages la base »: the shared settings become those of this computer, whose file is then emptied. */
export const asShared = (base: AppSettings, local: LocalSettings): AppSettings => mergeSettings(base, local);
