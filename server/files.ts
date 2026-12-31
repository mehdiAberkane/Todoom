// The data folder as the server reads and writes it, with the rules of the desktop
// app (paths.rs, load.rs, data.rs, attachments.rs, reading.rs, inbox.rs, snapshots.rs, archive.rs):
// only Todoom's own files, never through a link, never over a file that couldn't
// be read, atomically. The page is not trusted any more than in the app.

import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, sep } from "node:path";
import { allowed, isAttachment, isRestorable } from "../src/lib/dataPaths";
import { isId, MAX_DATA_FILE_BYTES } from "../src/lib/validate";
import { MAX_ATTACHMENT_BYTES } from "../src/lib/attachments";
import { refuseLinks } from "../cli/store";
import { LocalTrash, TrashError } from "../cli/localTrash";
import { BilingualError } from "../src/lib/bilingual";
import type { InboxFile } from "../src/lib/inbox";
import { kindOf } from "../src/lib/loadFolder";
import { checkSnapshotData, checkSnapshotFile, MAX_DATA_BYTES, MAX_SNAPSHOT_BYTES, openSnapshot, snapshotOf, SnapshotRefused, type SnapshotCheck, type SnapshotInfo } from "../src/lib/snapshots";
import { conflictDestination } from "../src/lib/conflicts";
import type { FileEntry, Loaded } from "../src/types";

const READING_DIR = "lecture";
export const INBOX_DIR = "boîte de réception";
const INBOX_MAX_BYTES = 64 * 1024;
export { MAX_SNAPSHOT_BYTES };
const FOLLOWERS = ["comments", "history", "attachments"];

/** A request the rules refuse: its reason, written by Todoom, is shown to the user. */
export class Refused extends BilingualError {}

function noLink(root: string, path: string) {
  try {
    refuseLinks(root, path);
  } catch {
    throw new Refused(`${path.slice(root.length + 1).split(sep).join("/")} passe par un lien : refusé, il pourrait mener hors du dossier Todoom.`, `${path.slice(root.length + 1).split(sep).join("/")} goes through a link: refused, it could lead outside the Todoom folder.`);
  }
}

export { allowed, isAttachment, isAttachmentName, type Access } from "../src/lib/dataPaths";

const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

const sizeOf = (path: string): number | null => {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
};

/** Joins a relative path to the data folder, refusing anything that could escape it. */
export function resolve(root: string, rel: string): string {
  const parts = rel.split("/");
  if (!rel || parts.some((x) => !x || x === "." || x === ".." || x.includes("\\") || x.includes(":") || x.includes("\0"))) throw new Refused(`Chemin invalide : ${rel}`, `Invalid path: ${rel}`);
  const target = join(root, ...parts);
  noLink(root, target);
  return target;
}

/** Writes a new file, never through a link left there. */
function writeNew(path: string, content: string | Uint8Array) {
  rmSync(path, { force: true });
  writeFileSync(path, content, { flag: "wx" });
}

/** Through a temp file and a rename, so a half-written file never gets synced. */
export function writeAtomic(target: string, content: string) {
  const tmp = target.replace(/\.json$/, "") + ".json.tmp";
  writeNew(tmp, content);
  // Drive or an antivirus holds a file for a moment: tried again before giving up on the rename.
  const renamed = [1, 2, 3].some((attempt) => {
    try {
      renameSync(tmp, target);
      return true;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * attempt);
      return false;
    }
  });
  if (!renamed) {
    // Some virtual drives refuse renames over existing files.
    rmSync(tmp, { force: true });
    if (isLink(target)) throw new Refused(`${target} passe par un lien : refusé.`, `${target} goes through a link: refused.`);
    writeFileSync(target, content);
  }
}

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Writes a data file; with `expected`, only over the version of that updatedAt, else gives back the one there ("" when it is gone). */
export function writeData(root: string, rel: string, content: string, expected?: string): string | null {
  if (Buffer.byteLength(content) > MAX_DATA_FILE_BYTES) throw new Refused(`${rel} dépasserait 5 Mo : pas écrit.`, `${rel} would be over 5 MB: not written.`);
  if (!allowed(rel, "write")) throw new Refused(`Écriture refusée : ${rel} n'est pas un fichier de données Todoom.`, `Write refused: ${rel} is not a Todoom data file.`);
  const target = resolve(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  const size = sizeOf(target);
  // A file with a date was expected and is gone: writing would bring it back (TOD-224).
  if (size === null && expected) return "";
  if (size !== null) {
    if (size > MAX_DATA_FILE_BYTES) throw new Refused(`${rel} est trop gros (plus de 5 Mo) : il n'est ni lu ni écrasé. Vérifie-le à la main.`, `${rel} is too large (over 5 MB): it is neither read nor overwritten. Check it by hand.`);
    const current = readFileSync(target, "utf8");
    if (!isJson(current)) throw new Refused(`${rel} est illisible (JSON invalide) : il n'est pas écrasé. Répare-le ou supprime-le à la main.`, `${rel} is unreadable (invalid JSON): it is not overwritten. Repair or delete it by hand.`);
    if (expected !== undefined && updatedAt(current) !== expected) return current;
  }
  writeAtomic(target, content);
  return null;
}

const updatedAt = (json: string): string => {
  const value = (JSON.parse(json) as { updatedAt?: unknown } | null)?.updatedAt;
  return typeof value === "string" ? value : "";
};

/** The local trash of the server (TOD-260), in its state folder, next to its snapshots. */
export const localTrash = (root: string, state: string) => new LocalTrash(join(state, "trash"), (p) => refuseLinks(root, p));

/** The name and group the page gives a deletion copied into the local trash. */
export interface TrashTagIn {
  group: string;
  label: string;
}

const trashTag = (v: unknown): TrashTagIn | undefined => {
  if (v === null || v === undefined) return undefined;
  const t = v as Record<string, unknown>;
  if (typeof t.group !== "string" || typeof t.label !== "string") throw new Refused("Argument invalide", "Invalid argument");
  return { group: t.group, label: t.label };
};

export function removeData(root: string, rel: string, trash?: unknown, state?: string, host = "serveur") {
  if (!allowed(rel, "remove")) throw new Refused(`Suppression refusée : ${rel} n'est pas une carte ni un tableau Todoom.`, `Deletion refused: ${rel} is neither a Todoom card nor a board.`);
  const target = resolve(root, rel);
  if (isLink(target)) throw new Refused(`${rel} passe par un lien : refusé.`, `${rel} goes through a link: refused.`);
  const tag = trashTag(trash);
  if (tag && state) {
    try {
      localTrash(root, state).keep(root, [rel], { label: tag.label, group: tag.group, by: { host } });
    } catch (e) {
      throw new Refused(`Copie dans la corbeille locale impossible, rien n'est supprimé : ${e instanceof Error ? e.message : e}`, `The copy to the local trash failed, nothing is deleted: ${e instanceof BilingualError ? e.en : e instanceof Error ? e.message : e}`);
    }
  }
  rmSync(target, { recursive: true, force: true });
}

export function restoreLocalTrash(root: string, state: string, name: string) {
  try {
    return localTrash(root, state).restore(root, name);
  } catch (e) {
    if (e instanceof TrashError) throw new Refused(e.message, e.en);
    throw e;
  }
}

export function emptyLocalTrash(root: string, state: string, name?: string) {
  try {
    localTrash(root, state).empty(name);
  } catch (e) {
    if (e instanceof TrashError) throw new Refused(e.message, e.en);
    throw e;
  }
}

// ---- Loading ------------------------------------------------------------------

export interface Listed {
  rel: string;
  path: string;
  mtime: number;
  size: number;
}

/** The most a load takes (MAX_DATA_FILES and MAX_TOTAL_BYTES of load.rs): past it, it is refused with a message. */
export const MAX_DATA_FILES = 100_000;
const MAX_TOTAL_BYTES = MAX_DATA_BYTES;

/** A folder that can hold Todoom's files (is_data_dir of paths.rs): the others are not entered, whatever they hold. */
export function isDataDir(rel: string): boolean {
  const p = rel.split("/");
  if (p.length === 1) return p[0] === ".presence" || p[0] === "boards";
  if (p[0] !== "boards") return false;
  if (p.length === 2) return true;
  if (p.length === 3) return p[2] === "cards" || p[2] === "agents" || FOLLOWERS.includes(p[2]);
  // The archive is entered only when the listing starts there.
  if (p.length === 4) return p[2] === "archive" || FOLLOWERS.includes(p[2]);
  return p.length === 5 && p[2] === "archive" && FOLLOWERS.includes(p[4]);
}

/** A .json file Todoom knows, conflict copies included (is_data_file of paths.rs). */
export const isDataFile = (rel: string) => {
  const p = rel.split("/");
  return kindOf(p) !== null || (p[0] === "boards" && ((p[2] === "conflicts" && p.length === 4) || (p[2] === "archive" && (p.length === 5 || p.length === 6))));
};

/** Todoom's .json files under `dir`: links neither followed nor listed, the folders kept apart left out; stopped once over `max`. */
export function list(root: string, dir = root, out: Listed[] = [], max = Infinity): Listed[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length > max) return out;
    if (e.isSymbolicLink()) continue;
    const path = join(dir, e.name);
    const rel = path.slice(root.length).split(sep).filter(Boolean).join("/");
    if (e.isDirectory()) {
      if (isDataDir(rel)) list(root, path, out, max);
    } else if (e.name.endsWith(".json") && isDataFile(rel)) {
      try {
        const s = statSync(path);
        out.push({ rel, path, mtime: s.mtimeMs, size: s.size });
      } catch {
        /* gone meanwhile */
      }
    }
  }
  return out;
}

/** The same without holding the server's only thread meanwhile, a few folders at a time (TOD-317). */
export async function listAsync(root: string, max = Infinity): Promise<Listed[]> {
  const out: Listed[] = [];
  const dirs = [""];
  const enter = async (at: string) => {
    let entries;
    try {
      entries = await readdir(join(root, at), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length > max) return;
      if (e.isSymbolicLink()) continue;
      const rel = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (isDataDir(rel)) dirs.push(rel);
      } else if (e.name.endsWith(".json") && isDataFile(rel)) {
        const path = join(root, rel);
        try {
          const s = await stat(path);
          out.push({ rel, path, mtime: s.mtimeMs, size: s.size });
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  while (dirs.length && out.length <= max) await Promise.all(dirs.splice(0, 16).map(enter));
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** Rewritten every minute whatever happens: left out of the revision (is_heartbeat of paths.rs). */
export function isHeartbeat(rel: string): boolean {
  const p = rel.split("/");
  return (p.length === 2 && p[0] === ".presence") || (p.length === 4 && p[0] === "boards" && p[2] === "agents");
}

function revisionOf(listed: Listed[], fresh: (l: Listed) => boolean): string {
  const state = listed
    .filter((l) => !isHeartbeat(l.rel))
    .map((l) => `${l.rel}\0${l.mtime}\0${l.size}\0${fresh(l)}`)
    .sort();
  return createHash("sha1").update(state.join("\n")).digest("hex").slice(0, 16);
}

/**
 * Loads the data files, reading only those that changed since the last load. A
 * file still being read after the deadline (Google Drive downloading it) is
 * listed as pending; its reading goes on and fills the cache.
 */
export function createLoader(root: string, deadlineMs = 15_000, read: (path: string) => Promise<string> = (p) => readFile(p, "utf8"), maxFiles = MAX_DATA_FILES, maxBytes = MAX_TOTAL_BYTES) {
  const cache = new Map<string, { mtime: number; size: number; content: string }>();
  const busy = new Map<string, Promise<void>>();
  const fresh = (l: Listed) => {
    const c = cache.get(l.path);
    return !!c && c.mtime === l.mtime && c.size === l.size;
  };
  const start = (l: Listed): Promise<void> => {
    const reading = read(l.path)
      .then(
        (content) => void cache.set(l.path, { mtime: l.mtime, size: l.size, content }),
        () => {}, // unreadable for now: stays pending
      )
      .finally(() => busy.delete(l.path));
    busy.set(l.path, reading);
    return reading;
  };
  return {
    /** What was just written under these paths is read again; everything without them. */
    forget(rels?: string[]): void {
      if (!rels) return cache.clear();
      const paths = rels.map((rel) => join(root, rel));
      for (const path of cache.keys()) if (paths.some((p) => path === p || path.startsWith(p + sep))) cache.delete(path);
    },
    async load(since?: string): Promise<Loaded> {
      const all = await listAsync(root, maxFiles);
      const listed = all.filter((l) => l.size <= MAX_DATA_FILE_BYTES);
      if (all.length > maxFiles || listed.reduce((n, l) => n + l.size, 0) > maxBytes)
        throw new Refused(`Dossier de données trop gros (au plus ${maxFiles} fichiers et ${Math.floor(maxBytes / 1024 / 1024)} Mo de JSON dans « boards »). Rien n'est chargé ni modifié : retire ce qui n'est pas à Todoom.`, `Data folder too large (at most ${maxFiles} files and ${Math.floor(maxBytes / 1024 / 1024)} MB of JSON in "boards"). Nothing is loaded nor changed: remove what isn't Todoom's.`);
      const tooBig = all.filter((l) => l.size > MAX_DATA_FILE_BYTES).map((l) => ({ path: l.rel, size: l.size }));
      const reads = listed
        .filter((l) => !fresh(l))
        .map((l) => {
          const earlier = busy.get(l.path);
          if (!earlier) return start(l);
          // An earlier load is reading it: if what it brings isn't this version, read here, once (TOD-196).
          return earlier.then(() => (fresh(l) ? undefined : (busy.get(l.path) ?? start(l))));
        });
      if (reads.length) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([Promise.all(reads), new Promise((done) => (timer = setTimeout(done, deadlineMs)))]);
        clearTimeout(timer);
      }
      const revision = revisionOf(listed, fresh);
      const unchanged = since === revision;
      const files: FileEntry[] = [];
      const pending: string[] = [];
      for (const l of listed) {
        if (!fresh(l)) pending.push(l.rel);
        else if (!unchanged || isHeartbeat(l.rel)) files.push({ path: l.rel, content: cache.get(l.path)!.content });
      }
      return { files, pending, tooBig, revision, unchanged };
    },
  };
}

// ---- Attachments ----------------------------------------------------------------

function attachmentTarget(root: string, rel: string): string {
  if (!isAttachment(rel)) throw new Refused(`Pièce jointe refusée : ${rel}`, `Attachment refused: ${rel}`);
  return resolve(root, rel);
}

export function writeAttachment(root: string, rel: string, base64: string) {
  const target = attachmentTarget(root, rel);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Refused("Pièce jointe refusée : contenu invalide.", "Attachment refused: invalid content.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Refused("Fichier trop gros (10 Mo au plus)", "File too large (10 MB at most)");
  if (existsSync(target)) throw new Refused(`${rel} existe déjà`, `${rel} already exists`);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.part`;
  writeNew(tmp, bytes);
  renameSync(tmp, target);
}

/** Moves a conflict copy into its conflicts/ folder (conflictDestination), never over a file there (TOD-151, TOD-227). */
export function putAwayConflict(root: string, rel: string) {
  const away = conflictDestination(rel, Date.now());
  if (!away) throw new Refused(`${rel} n'est pas une copie de conflit`, `${rel} is not a conflict copy`);
  const source = resolve(root, rel);
  if (sizeOf(source) === null) return; // already gone
  const target = resolve(root, away);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(source, target);
}

export function hasAttachment(root: string, rel: string): boolean {
  return sizeOf(attachmentTarget(root, rel)) !== null;
}

export function readAttachment(root: string, rel: string): string {
  const target = attachmentTarget(root, rel);
  const size = sizeOf(target);
  if (size === null) throw new Refused(`${rel} introuvable`, `${rel} not found`);
  if (size > MAX_ATTACHMENT_BYTES) throw new Refused(`${rel} est trop gros pour être affiché`, `${rel} is too large to be shown`);
  return readFileSync(target).toString("base64");
}

// ---- Phone summaries and inbox ----------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const isReadingName = (n: string) => n.length <= 160 && n.length > 3 && n.endsWith(".md") && !n.startsWith(".") && !n.startsWith(" ") && !CONTROL.test(n) && !/[/\\:*?"<>|]/.test(n);
const isInboxName = (n: string) => n.length > 0 && n.length <= 255 && !n.startsWith(".") && !CONTROL.test(n) && !/[/\\:]/.test(n);

function subFile(root: string, dir: string, name: string, valid: (n: string) => boolean): string {
  if (!valid(name)) throw new Refused(`Fichier refusé : ${name}`, `File refused: ${name}`);
  const target = join(root, dir, name);
  noLink(root, target);
  return target;
}

const names = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

export const listReading = (root: string) => names(join(root, READING_DIR)).filter(isReadingName);

export function writeReading(root: string, name: string, content: string) {
  const target = subFile(root, READING_DIR, name, isReadingName);
  if (Buffer.byteLength(content) > MAX_DATA_FILE_BYTES) throw new Refused(`Résumé trop gros, non écrit : ${name}`, `Summary too large, not written: ${name}`);
  // Already this text: not written again, as in reading.rs (TOD-315).
  try {
    if (statSync(target).size === Buffer.byteLength(content) && readFileSync(target, "utf8") === content) return;
  } catch {
    // Not there yet.
  }
  mkdirSync(dirname(target), { recursive: true });
  writeAtomic(target, content);
}

export const removeReading = (root: string, name: string) => rmSync(subFile(root, READING_DIR, name, isReadingName), { force: true });

export function listInbox(root: string, create = true): InboxFile[] {
  const dir = join(root, INBOX_DIR);
  noLink(root, dir);
  if (create) mkdirSync(dir, { recursive: true });
  return names(dir)
    .filter(isInboxName)
    .flatMap((name) => {
      try {
        const s = lstatSync(join(dir, name));
        return s.isFile() ? [{ name, size: s.size }] : [];
      } catch {
        return [];
      }
    });
}

export function readInbox(root: string, name: string): string {
  const path = subFile(root, INBOX_DIR, name, isInboxName);
  const size = sizeOf(path);
  if (size === null) throw new Refused(`${name} introuvable`, `${name} not found`);
  if (size > INBOX_MAX_BYTES) throw new Refused(`${name} est trop gros`, `${name} is too large`);
  return readFileSync(path, "utf8");
}

export function removeInbox(root: string, name: string) {
  const path = subFile(root, INBOX_DIR, name, isInboxName);
  if (existsSync(path) && statSync(path).isFile()) rmSync(path);
}

export type Loader = ReturnType<typeof createLoader>;

// ---- The server's own state, outside the data folder: snapshots and settings -----

function snapshotPath(state: string, name: string): string {
  if (!name || name.length > 80 || name.startsWith(".") || !/^[A-Za-z0-9_-]+$/.test(name)) throw new Refused(`Nom d'instantané invalide : ${name}`, `Invalid snapshot name: ${name}`);
  const dir = join(state, "snapshots");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${name}.json`);
}

export function listSnapshots(state: string): SnapshotInfo[] {
  return names(join(state, "snapshots"))
    .filter((n) => /^[A-Za-z0-9_-]{1,80}\.json$/.test(n))
    .map((n) => ({ name: n.slice(0, -5), size: sizeOf(join(state, "snapshots", n)) ?? 0 }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Copies the data files into a snapshot, as the app does (snapshots.rs). False: some are still being read. */
export async function takeSnapshot(root: string, state: string, loader: Loader, name: string, host: string): Promise<boolean> {
  const path = snapshotPath(state, name);
  const { files, pending } = await loader.load();
  if (pending.length) return false;
  // The archive kept apart too (TOD-122): refused over the caps of a load, the snapshot fails rather than leaving it out.
  const snapshot = snapshotOf([...files, ...readArchive(root)], host);
  refusedAs(() => checkSnapshotData(snapshot));
  writeSnapshot(path, JSON.stringify(snapshot));
  return true;
}

function writeSnapshot(path: string, content: string) {
  refusedAs(() => checkSnapshotFile(Buffer.byteLength(content)));
  writeAtomic(path, content);
}

/** A snapshot's refusal, as the server's own. */
function refusedAs<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof SnapshotRefused) throw new Refused(e.message, e.en);
    throw e;
  }
}

export const deleteSnapshot = (state: string, name: string) => rmSync(snapshotPath(state, name), { force: true });

/** A stored snapshot read and checked as a restore does it; the reason, when it would be refused. */
function openStored(state: string, name: string) {
  const path = snapshotPath(state, name);
  const size = sizeOf(path);
  if (size === null) throw new Refused(`${name} introuvable`, `${name} not found`);
  refusedAs(() => checkSnapshotFile(size));
  try {
    return openSnapshot(readFileSync(path, "utf8"));
  } catch (e) {
    if (e instanceof SnapshotRefused) throw new Refused(e.message, e.en);
    throw e;
  }
}

/** A dry run of a restore (TOD-259): nothing is written. */
export function checkSnapshot(state: string, name: string): SnapshotCheck {
  const { createdAt, entries, skipped } = openStored(state, name);
  return { createdAt, files: entries.length, skipped };
}

export function restoreSnapshot(root: string, state: string, name: string): { written: number; removed: number; skipped: string[] } {
  // Everything is checked before anything is touched.
  const { entries, skipped, all: files } = openStored(state, name);
  // Written first, removed after: cut short, a restore leaves what was there.
  for (const [rel, content] of entries) {
    const target = resolve(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeAtomic(target, content);
  }
  let removed = 0;
  for (const l of list(root)) {
    if (!isRestorable(l.rel) || Object.hasOwn(files, l.rel)) continue;
    rmSync(l.path);
    removed++;
  }
  return { written: entries.length, removed, skipped };
}

export function readLocalSettings(state: string): string | null {
  const path = join(state, "settings.json");
  const size = sizeOf(path);
  if (size === null) return null;
  if (size > MAX_DATA_FILE_BYTES) throw new Refused("Les réglages font plus de 5 Mo : ils ne sont ni lus ni écrits.", "The settings are over 5 MB: they are neither read nor written.");
  return readFileSync(path, "utf8");
}

export function saveLocalSettings(state: string, content: string) {
  if (Buffer.byteLength(content) > MAX_DATA_FILE_BYTES) throw new Refused("Les réglages font plus de 5 Mo : ils ne sont ni lus ni écrits.", "The settings are over 5 MB: they are neither read nor written.");
  const parsed: unknown = isJson(content) ? JSON.parse(content) : null;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Refused("Les réglages doivent être un objet JSON.", "The settings must be a JSON object.");
  mkdirSync(state, { recursive: true });
  writeAtomic(join(state, "settings.json"), content);
}

// ---- The archive kept apart (archive.rs) -------------------------------------------

export function readArchive(root: string, boardId?: string, maxFiles = MAX_DATA_FILES, maxBytes = MAX_TOTAL_BYTES): FileEntry[] {
  if (boardId !== undefined && !isId(boardId)) throw new Refused(`Identifiant invalide : ${boardId}`, `Invalid identifier: ${boardId}`);
  return readBoardFolders(root, "archive", boardId, maxFiles, maxBytes);
}

/** The conflict copies put away in the boards' conflicts/ folders (TOD-162). */
export const readConflicts = (root: string, maxFiles = MAX_DATA_FILES, maxBytes = MAX_TOTAL_BYTES) => readBoardFolders(root, "conflicts", undefined, maxFiles, maxBytes);

/** Under the same caps as a load (TOD-220): past them, refused from the listing, before anything is read. */
function readBoardFolders(root: string, folder: "archive" | "conflicts", boardId: string | undefined, maxFiles: number, maxBytes: number): FileEntry[] {
  const boards = boardId !== undefined ? [boardId] : names(join(root, "boards")).filter(isId);
  const listed: Listed[] = [];
  for (const b of boards) {
    let dir: string;
    try {
      dir = resolve(root, `boards/${b}/${folder}`);
    } catch {
      continue; // through a link: not read
    }
    if (!isLink(dir)) list(root, dir, listed, maxFiles);
    if (listed.length > maxFiles) break;
  }
  const bytes = listed.filter((l) => l.size <= MAX_DATA_FILE_BYTES).reduce((n, l) => n + l.size, 0);
  if (listed.length > maxFiles || bytes > maxBytes)
    throw new Refused(`${folder === "archive" ? "L'archive" : "Les copies de conflit"} des tableaux dépasse ${maxFiles} fichiers ou ${Math.floor(maxBytes / 1024 / 1024)} Mo : rien n'en est lu. Retire de « boards/…/${folder} » ce qui n'est pas à Todoom.`, `The boards' ${folder === "archive" ? "archive" : "conflict copies"} are over ${maxFiles} files or ${Math.floor(maxBytes / 1024 / 1024)} MB: none is read. Remove from "boards/…/${folder}" what isn't Todoom's.`);
  return listed.filter((l) => l.size <= MAX_DATA_FILE_BYTES).map((l) => ({ path: l.rel, content: readFileSync(l.path, "utf8") }));
}

/** Moves one file, never through a link; a file already at `to` is replaced. */
function moveFile(from: string, to: string) {
  if (isLink(from) || isLink(to)) throw new Refused(`${from} passe par un lien : refusé.`, `${from} goes through a link: refused.`);
  try {
    renameSync(from, to);
  } catch {
    rmSync(to, { force: true });
    copyFileSync(from, to);
    rmSync(from);
  }
}

function moveFiles(from: string, to: string) {
  if (!existsSync(from)) return;
  if (isLink(from)) throw new Refused(`${from} passe par un lien : refusé.`, `${from} goes through a link: refused.`);
  if (!statSync(from).isDirectory()) return;
  const entries = readdirSync(from, { withFileTypes: true });
  if (entries.length) mkdirSync(to, { recursive: true });
  // Only plain files follow a card; a link or a folder found there stays where it is.
  for (const e of entries) if (e.isFile()) moveFile(join(from, e.name), join(to, e.name));
  try {
    rmdirSync(from);
  } catch {
    /* not empty */
  }
}

/** Puts an archived card in its board's archive, or brings it back. The card itself moves last. */
export function archiveCardFiles(root: string, boardId: string, cardId: string, back: boolean) {
  for (const id of [boardId, cardId]) if (!isId(id)) throw new Refused(`Identifiant invalide : ${id}`, `Invalid identifier: ${id}`);
  const cold = resolve(root, `boards/${boardId}/archive/${cardId}`);
  const live = resolve(root, `boards/${boardId}/cards/${cardId}.json`);
  const coldCard = join(cold, "card.json");
  const followers = FOLLOWERS.map((kind) => [resolve(root, `boards/${boardId}/${kind}/${cardId}`), resolve(root, `boards/${boardId}/archive/${cardId}/${kind}`)]);
  if (back) {
    for (const [on, away] of followers) moveFiles(away, on);
    if (existsSync(coldCard)) {
      // The card is on the board already (written back meanwhile): that copy wins.
      if (existsSync(live)) rmSync(coldCard);
      else {
        mkdirSync(dirname(live), { recursive: true });
        moveFile(coldCard, live);
      }
    }
    try {
      rmdirSync(cold);
    } catch {
      /* not empty */
    }
    return;
  }
  if (!existsSync(live)) {
    if (existsSync(coldCard)) return;
    throw new Refused(`Carte ${cardId} introuvable`, `Card ${cardId} not found`);
  }
  let card: { id?: unknown; archivedAt?: unknown } = {};
  if ((sizeOf(live) ?? 0) <= MAX_DATA_FILE_BYTES) {
    const text = readFileSync(live, "utf8");
    if (isJson(text)) card = JSON.parse(text) ?? {};
  }
  if (card.id !== cardId || typeof card.archivedAt !== "string" || !card.archivedAt) throw new Refused(`La carte ${cardId} n'est pas archivée : elle reste sur le tableau.`, `Card ${cardId} is not archived: it stays on the board.`);
  for (const [on, away] of followers) moveFiles(on, away);
  mkdirSync(cold, { recursive: true });
  moveFile(live, coldCard);
}

/**
 * Moves a card to another board by moving its files, as the desktop does (TOD-223): the
 * card is written in `to` first, then its comments, history and attachments move as they
 * are on disk, then the old card goes. Changed meanwhile (`expected`): given back, nothing
 * moves. Done again, it finishes an interrupted move.
 */
export function moveCardToBoard(root: string, from: string, to: string, cardId: string, content: string, expected: string): string | null {
  for (const id of [from, to, cardId]) if (!isId(id)) throw new Refused(`Identifiant invalide : ${id}`, `Invalid identifier: ${id}`);
  if (from === to) throw new Refused(`Identifiant invalide : ${to}`, `Invalid identifier: ${to}`);
  const card = (isJson(content) ? JSON.parse(content) : null) as { id?: unknown; boardId?: unknown } | null;
  if (card?.id !== cardId || (card.boardId !== undefined && card.boardId !== to)) throw new Refused(`Identifiant invalide : ${cardId}`, `Invalid identifier: ${cardId}`);
  if (Buffer.byteLength(content) > MAX_DATA_FILE_BYTES) throw new Refused(`La carte ${cardId} dépasserait 5 Mo : pas déplacée.`, `Card ${cardId} would be over 5 MB: not moved.`);
  const src = resolve(root, `boards/${from}/cards/${cardId}.json`);
  const dst = resolve(root, `boards/${to}/cards/${cardId}.json`);
  if (existsSync(src)) {
    const current = readFileSync(src, "utf8");
    if (!isJson(current)) throw new Refused(`La carte ${cardId} est illisible (JSON invalide) : elle n'est pas déplacée.`, `Card ${cardId} is unreadable (invalid JSON): it is not moved.`);
    if (updatedAt(current) !== expected) return current;
    writeData(root, `boards/${to}/cards/${cardId}.json`, content);
  } else if (!existsSync(dst)) throw new Refused(`Carte ${cardId} introuvable`, `Card ${cardId} not found`);
  for (const kind of FOLLOWERS) moveFiles(resolve(root, `boards/${from}/${kind}/${cardId}`), resolve(root, `boards/${to}/${kind}/${cardId}`));
  if (existsSync(src)) rmSync(src);
  return null;
}
