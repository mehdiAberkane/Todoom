// The latest commits of a board's SVN repository (TOD-340). SVN has no pull request: they
// are the nearest thing. Read over https, as an svn client would ask, so none has to be
// installed: by the app (sites.rs) and by the todoom MCP server (cli/svn.ts), both with the
// questions of svnAsks.json. Messages are written by others: kept as plain text.

import type { Board, Card } from "../types";
import { refsIn } from "./shortid";
import { parsePlugin, pluginKey } from "./wpPlugin";

export interface SvnRepo {
  host: string;
  /** From the repository's root, without a slash at either end; its case counts. */
  path: string;
}

export interface SvnCommit {
  revision: number;
  author: string;
  /** ISO; null when the repository doesn't say. */
  date: string | null;
  message: string;
}

const WORDPRESS = "plugins.svn.wordpress.org";

/** The repository, or a folder of it, named by its https address; null for anything else (svn://, a password in it…). */
export function parseSvn(text: string | undefined): SvnRepo | null {
  const m = /^https:\/\/([A-Za-z0-9][A-Za-z0-9.-]{0,252})\/(.+?)\/*$/.exec(text?.trim() ?? "");
  if (!m) return null;
  const parts = m[2].split("/");
  return parts.length <= 20 && parts.every((p) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(p)) ? { host: m[1].toLowerCase(), path: parts.join("/") } : null;
}

/** The board's own, else its WordPress.org plugin's. */
export function boardSvn(board: Pick<Board, "svn" | "plugin">): SvnRepo | null {
  if (board.svn) return parseSvn(board.svn);
  const slug = parsePlugin(board.plugin);
  return slug ? { host: WORDPRESS, path: slug } : null;
}

/** Its name in this computer's answers; a plugin's is allowed with the plugin. */
export const svnKey = ({ host, path }: SvnRepo) => (host === WORDPRESS ? pluginKey(path.split("/")[0]) : `svn:${host}/${path}`.toLowerCase());
export const svnUrl = ({ host, path }: SvnRepo) => `https://${host}/${path}/`;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (_all, dec: string, hex: string, name: string) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}

/** What an element of a commit holds; base64 when the text couldn't be written in XML. */
function field(block: string, name: string): string {
  const m = new RegExp(`<(?:\\w+:)?${name}\\b([^>]*)>([^<]*)<`).exec(block);
  if (!m) return "";
  if (!/encoding="base64"/.test(m[1])) return decode(m[2]);
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(m[2].trim()), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

/** The commits of a log report, latest first. */
export function parseSvnLog(xml: string): SvnCommit[] {
  if (!/<(?:\w+:)?log-report\b/.test(xml)) throw new Error("failed:unexpected answer");
  const commits: SvnCommit[] = [];
  for (const [, block] of xml.matchAll(/<(?:\w+:)?log-item\b[^>]*>([\s\S]*?)<\/(?:\w+:)?log-item>/g)) {
    const revision = Number(field(block, "version-name"));
    if (!Number.isInteger(revision) || revision < 1) continue;
    const date = field(block, "date");
    commits.push({
      revision,
      author: field(block, "creator-displayname").trim().slice(0, 100),
      date: Number.isNaN(Date.parse(date)) ? null : new Date(date).toISOString(),
      message: field(block, "comment").trim().slice(0, 2000),
    });
  }
  return commits.sort((a, b) => b.revision - a.revision);
}

/** The board's cards a message names (TOD-12), by its key or one it had. */
export function cardsOfMessage(message: string, board: Pick<Board, "key" | "formerKeys">, cards: Card[]): Card[] {
  const keys = [board.key, ...(board.formerKeys ?? [])].filter(Boolean);
  const numbers = new Set(refsIn(message).flatMap((ref) => (keys.includes(ref.slice(0, ref.lastIndexOf("-"))) ? Number(ref.slice(ref.lastIndexOf("-") + 1)) : [])));
  return cards.filter((c) => c.number != null && numbers.has(c.number));
}
