// The paths of the data folder Todoom itself may write or remove: allowed() of
// src-tauri/src/paths.rs, kept the same here for the command, `todoom serve` and the
// snapshots. A rule changed on one side is changed on the other.

import { isId } from "./validate";

const FOLLOWERS = ["comments", "history", "attachments"];

export type Access = "write" | "remove";

/** The shared background image's file (TOD-254), at the top of the folder. */
export const isBackgroundFile = (f: string) => f.startsWith("background-") && f.endsWith(".json") && isId(f.slice("background-".length, -5));

const jsonId = (f: string) => f.endsWith(".json") && isId(f.slice(0, -5));

export function isAttachmentName(s: string): boolean {
  const dash = s.indexOf("-");
  return s.length <= 160 && dash > 0 && isId(s.slice(0, dash)) && s.length > dash + 1 && !s.startsWith(".") && !s.includes("..") && !s.toLowerCase().endsWith(".json") && /^[A-Za-z0-9_.-]+$/.test(s);
}

export function isAttachment(rel: string): boolean {
  const p = rel.split("/");
  return p.length === 5 && p[0] === "boards" && isId(p[1]) && p[2] === "attachments" && isId(p[3]) && isAttachmentName(p[4]);
}

/** The only paths the page may write or remove (allowed() of paths.rs), checked on both sides against allowed.cases.json. */
export function allowed(rel: string, access: Access): boolean {
  const p = rel.split("/");
  const write = access === "write";
  if (p.length === 1) return (write && p[0] === "settings.json") || isBackgroundFile(p[0]);
  if (p.length === 2) {
    if (p[0] === ".presence") return write && jsonId(p[1]);
    return !write && p[0] === "boards" && isId(p[1]);
  }
  const [top, board, kind, card, file, last] = p;
  if (top !== "boards" || !isId(board)) return false;
  if (p.length === 3) return write && (kind === "board.json" || kind === "info.json");
  if (p.length === 4) {
    if (kind === "cards") return jsonId(card);
    if (!write && (FOLLOWERS.includes(kind) || kind === "archive")) return isId(card);
    return false;
  }
  if (!isId(card)) return false;
  if (p.length === 5) {
    if (kind === "comments") return jsonId(file);
    if (kind === "history") return write && jsonId(file);
    if (kind === "attachments") return jsonId(file) || (!write && isAttachmentName(file));
    return write && kind === "archive" && file === "card.json";
  }
  if (p.length === 6) return write && kind === "archive" && FOLLOWERS.includes(file) && jsonId(last);
  return false;
}

/**
 * The data files a snapshot holds and a restore may write or remove: those the app
 * itself writes, the presence files apart (TOD-109, TOD-216). Not the agent's state,
 * the conflict copies, nor a file with an unexpected name (`board (1).json`).
 */
export const isRestorable = (rel: string) => allowed(rel, "write") && !rel.startsWith(".presence/");

/**
 * A path that stays inside the data folder: no empty part, no « . » or « .. », no
 * « \\ » nor « : ». A snapshot file with another path is refused whole; one inside
 * with an unexpected name is only left out (TOD-216).
 */
export const staysInside = (rel: string) => rel.split("/").every((p) => p !== "" && p !== "." && p !== ".." && !/[\\:]/.test(p));

/** The files of a snapshot to put back, and those left out; null when a path would leave the folder. */
export function sortSnapshotFiles<T>(files: Record<string, T>): { kept: [string, T][]; skipped: string[] } | null {
  const all = Object.entries(files);
  if (all.some(([rel]) => !staysInside(rel))) return null;
  return { kept: all.filter(([rel]) => isRestorable(rel)), skipped: all.filter(([rel]) => !isRestorable(rel)).map(([rel]) => rel).sort() };
}
