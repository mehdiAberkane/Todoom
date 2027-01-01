import type { CiAsk } from "./ciArgs";
import type { DriveReport } from "./driveStatus";
import { invoke } from "@tauri-apps/api/core";
import { conflictDestination } from "./conflicts";
import { listen } from "@tauri-apps/api/event";
import { t } from "./i18n";
import { checkSnapshot, restorePlan, snapshotOf, type SnapshotCheck, type SnapshotInfo } from "./snapshots";
import { isCold, moveInMap, moveToBoardInMap } from "./coldStorage";
import type { InboxFile } from "./inbox";
import { svnKey } from "./svn";
import { pluginKey, type PluginAsk } from "./wpPlugin";
import { createHttpBackend, downloadExport } from "./httpBackend";

import type { FileEntry, Loaded } from "../types";
import { clipLabel, isTrashPath, kindOfPaths, parseTrashEntry, trashKindOf, trashToPrune, type TrashEntry } from "./localTrash";
export type { FileEntry, Loaded };

/** What a restore did; skipped: the snapshot's files with a name Todoom doesn't write, left out (TOD-216). */
export interface Restored {
  written: number;
  removed: number;
  skipped: string[];
}

/** What a deletion copied into the local trash is called, and the deletion it belongs to (a card and its comments are one). */
export interface TrashTag {
  group: string;
  label: string;
}

export interface TrashRestored {
  restored: string;
  label: string;
  files: number;
}

export interface Backend {
  kind: "tauri" | "browser" | "http";
  getDataDir(): Promise<string | null>;
  setDataDir(path: string): Promise<void>;
  suggestDataDir(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  hostname(): Promise<string>;
  /** Every data file; given the last revision read, only the heartbeats when nothing else changed since. */
  /** `took`: how long the load before took in the page (received, then read and drawn), for the log. */
  loadAll(since?: string, took?: [number, number]): Promise<Loaded>;
  /**
   * Writes a data file. With `expected` (the updatedAt of the version the content was
   * made from), writes only if the file still has it, else gives back what it holds.
   */
  write(path: string, content: string, expected?: string): Promise<string | null | void>;
  /** Removes a data file or folder; with `trash`, a copy goes to this computer's local trash first (TOD-260). */
  remove(path: string, trash?: TrashTag): Promise<void>;
  /** The local trash (TOD-260): what was deleted for good, kept 30 days on this computer, newest first. */
  listLocalTrash(): Promise<TrashEntry[]>;
  /** Puts a deletion back in the data folder; refused when one of its files is there again. */
  restoreLocalTrash(name: string): Promise<TrashRestored>;
  /** Deletes one deletion of the local trash for good, or all of them. */
  emptyLocalTrash(name?: string): Promise<void>;
  /** Fires when another machine changed the data folder. */
  onChange(cb: () => void): Promise<() => void>;
  /** Writes an attached file once (base64), next to its card. */
  writeAttachment(path: string, base64: string): Promise<void>;
  readAttachment(path: string): Promise<string>;
  /** Whether the attached file is there (a restored snapshot brings back only its description). */
  hasAttachment(path: string): Promise<boolean>;
  /** Moves a card's Drive conflict copy into its board's conflicts/ folder (TOD-151). */
  putAwayConflict(path: string): Promise<void>;
  /** Shows the attached file in the system's file manager. */
  revealAttachment(path: string): Promise<void>;
  /** Language of the messages the backend itself writes (refusals, errors). */
  setLanguage(lang: "fr" | "en"): Promise<void>;
  /** Saves an export (Markdown, CSV) where the user chooses; false when they cancel. */
  saveExport(fileName: string, content: string): Promise<boolean>;
  /** The plain text summaries for the phone, in the data folder's « lecture » subfolder (see reading.ts). */
  listReading(): Promise<string[]>;
  writeReading(name: string, content: string): Promise<void>;
  removeReading(name: string): Promise<void>;
  /** Ideas dropped from the phone into the data folder's inbox (see inbox.ts). */
  listInbox(): Promise<InboxFile[]>;
  readInbox(name: string): Promise<string>;
  removeInbox(name: string): Promise<void>;
  /** The open pull/merge requests of a repository, as gh or glab print them (see reviews.ts). */
  /** The open and recently merged PR/MR of a repository, as gh's or glab's GraphQL answer. */
  listReviews(forge: string, host: string, path: string): Promise<string>;
  /** The CI of a repository, as gh or glab answers: what can be asked is in ciArgs.ts. */
  readCi(forge: string, host: string, path: string, what: CiAsk, id?: string): Promise<string>;
  /** What WordPress.org says of a plugin (pluginAsks.json), once allowed on this computer; read by wpPlugin.ts. */
  readPlugin(slug: string, what: PluginAsk): Promise<string>;
  /** The latest commits of an SVN repository, once allowed on this computer; read by svn.ts. */
  readSvn(host: string, path: string): Promise<string>;
  /** Writes how long a look at the repositories took in the app's log (TOD-251). */
  logReviewPass(repos: number, failed: number, ms: number): Promise<void>;
  /** Forge hosts allowed (true) or refused (false) on this computer, besides github.com and gitlab.com. */
  forgeHosts(): Promise<Record<string, boolean>>;
  setForgeHost(host: string, allowed: boolean): Promise<void>;
  /** Repositories allowed (true) or refused (false) on this computer, by repoKey (TOD-244); null: never asked yet. */
  forgeRepos(): Promise<Record<string, boolean> | null>;
  setForgeRepos(repos: string[], allowed: boolean): Promise<void>;
  /** The settings changed on this computer only, as its own file holds them (see localSettings.ts); null when it has none. */
  localSettings(): Promise<string | null>;
  /** Writes that file whole: a JSON object. */
  saveLocalSettings(content: string): Promise<void>;
  /** Cards approved for the Python agent on this computer (agentApproval.ts), out of Drive; absent where no agent runs (todoom serve). */
  agentApprovals?(): Promise<string | null>;
  saveAgentApprovals?(content: string): Promise<void>;
  /** Whether Google Drive runs on this computer (driveStatus.ts); absent where the page isn't on the computer that holds the data (todoom serve). */
  driveStatus?(): Promise<DriveReport>;
  startDrive?(): Promise<void>;
  /** Snapshots of the data folder, kept on this computer (see snapshots.ts), newest first. */
  listSnapshots(): Promise<SnapshotInfo[]>;
  /** Copies the data files into a snapshot, on the disk's side (TOD-253). False: some aren't downloaded yet, none made. */
  takeSnapshot(name: string): Promise<boolean>;
  deleteSnapshot(name: string): Promise<void>;
  /** A dry run of a restore (TOD-259): rejects with the reason when the snapshot would be refused. */
  checkSnapshot(name: string): Promise<SnapshotCheck>;
  /** Puts the data files back as in the snapshot; the data files made since are removed. */
  restoreSnapshot(name: string): Promise<Restored>;
  /** The JSON files of the archive kept apart (see coldStorage.ts), of one board or of all. */
  readArchive(boardId?: string): Promise<FileEntry[]>;
  /** The conflict copies put away in the boards' conflicts/ folders (TOD-162). */
  readConflicts(): Promise<FileEntry[]>;
  /** Moves an archived card and what follows it to its board's archive, or back (`back`). */
  archiveCardFiles(boardId: string, cardId: string, back: boolean): Promise<void>;
  /**
   * Moves a card to another board by moving its files (TOD-223): `content` is written in
   * `to`, then its comments, history and attachments move as they are on disk, then the
   * old card file goes. Gives back the card of `from` when its updatedAt isn't `expected`
   * (changed meanwhile: nothing moves). Done again, it finishes an interrupted move.
   */
  moveCardToBoard(from: string, to: string, cardId: string, content: string, expected: string): Promise<string | null>;
}

const tauriBackend: Backend = {
  kind: "tauri",
  getDataDir: () => invoke<string | null>("get_data_dir"),
  setDataDir: (path) => invoke("set_data_dir", { path }),
  suggestDataDir: () => invoke<string | null>("suggest_data_dir"),
  // The dialogs are opened from Rust, which keeps what they return: a folder or a
  // save path can only be one the user chose, never one made up by the page.
  pickFolder: () => invoke<string | null>("pick_data_dir", { title: t("setup.pickTitle") }),
  hostname: () => invoke<string>("hostname"),
  loadAll: (since, took) => invoke<Loaded>("load_all", { since: since ?? null, took: took ?? null }),
  write: (path, content, expected) => invoke("write_file", { path, content, expected }),
  remove: (path, trash) => invoke("remove_path", { path, trash: trash ?? null }),
  listLocalTrash: () => invoke("list_local_trash"),
  restoreLocalTrash: (name) => invoke("restore_local_trash", { name }),
  emptyLocalTrash: (name) => invoke("empty_local_trash", { name: name ?? null }),
  onChange: (cb) => listen("todoom://changed", () => cb()),
  setLanguage: (lang) => invoke("set_language", { lang }),
  writeAttachment: (path, data) => invoke("write_attachment", { path, data }),
  readAttachment: (path) => invoke<string>("read_attachment", { path }),
  hasAttachment: (path) => invoke<boolean>("has_attachment", { path }),
  putAwayConflict: (path) => invoke("put_away_conflict", { path }),
  revealAttachment: (path) => invoke("reveal_attachment", { path }),
  saveExport: (fileName, content) => invoke<boolean>("save_export", { fileName, content }),
  listReading: () => invoke<string[]>("list_reading"),
  writeReading: (name, content) => invoke("write_reading", { name, content }),
  removeReading: (name) => invoke("remove_reading", { name }),
  listInbox: () => invoke<InboxFile[]>("list_inbox"),
  readInbox: (name) => invoke<string>("read_inbox", { name }),
  removeInbox: (name) => invoke("remove_inbox", { name }),
  listReviews: (forge, host, path) => invoke<string>("list_reviews", { forge, host, path }),
  readCi: (forge, host, path, what, id) => invoke<string>("read_ci", { forge, host, path, what, id: id ?? null }),
  readPlugin: (slug, what) => invoke<string>("read_plugin", { slug, what }),
  readSvn: (host, path) => invoke<string>("read_svn", { host, path }),
  logReviewPass: (repos, failed, ms) => invoke("log_review_pass", { repos, failed, ms: Math.round(ms) }),
  forgeHosts: () => invoke<Record<string, boolean>>("forge_hosts"),
  setForgeHost: (host, allowed) => invoke("set_forge_host", { host, allowed }),
  forgeRepos: () => invoke<Record<string, boolean> | null>("forge_repos"),
  setForgeRepos: (repos, allowed) => invoke("set_forge_repos", { repos, allowed }),
  localSettings: () => invoke<string | null>("local_settings"),
  saveLocalSettings: (content) => invoke("save_local_settings", { content }),
  agentApprovals: () => invoke<string | null>("agent_approvals"),
  saveAgentApprovals: (content) => invoke("save_agent_approvals", { content }),
  driveStatus: () => invoke<DriveReport>("drive_status"),
  startDrive: () => invoke("start_drive"),
  listSnapshots: () => invoke<SnapshotInfo[]>("list_snapshots"),
  takeSnapshot: (name) => invoke<boolean>("take_snapshot", { name }),
  deleteSnapshot: (name) => invoke("delete_snapshot", { name }),
  checkSnapshot: (name) => invoke<SnapshotCheck>("check_snapshot", { name }),
  restoreSnapshot: (name) => invoke<Restored>("restore_snapshot", { name }),
  readArchive: (boardId) => invoke<FileEntry[]>("read_archive", { board: boardId ?? null }),
  readConflicts: () => invoke<FileEntry[]>("read_conflicts"),
  archiveCardFiles: (boardId, cardId, back) => invoke("archive_card_files", { board: boardId, card: cardId, back }),
  moveCardToBoard: (from, to, cardId, content, expected) => invoke<string | null>("move_card_to_board", { from, to, card: cardId, content, expected }),
};

// Lets the UI run in a plain browser (vite dev) with the same file layout kept in localStorage.
const FS_KEY = "todoom-fs";
// Attached files, kept apart: they are never part of a load.
const ATTACH_KEY = "todoom-attachments";
const readAttachments = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(ATTACH_KEY) ?? "{}");
  } catch {
    return {};
  }
};

// Forge hosts allowed or refused, as the app keeps them in its own settings.
const FORGE_HOSTS_KEY = "todoom-forge-hosts";
const readForgeHosts = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(FORGE_HOSTS_KEY) ?? "{}");
  } catch {
    return {};
  }
};

const FORGE_REPOS_KEY = "todoom-forge-repos";
const readForgeRepos = (): Record<string, boolean> | null => {
  try {
    return JSON.parse(localStorage.getItem(FORGE_REPOS_KEY) ?? "null");
  } catch {
    return null;
  }
};

// This computer's own settings file, as it is: a test may put an unreadable one there.
const LOCAL_SETTINGS_KEY = "todoom-local-settings";

// The state of Google Drive, as drive.rs gives it.
const DRIVE_KEY = "todoom-drive";

// The inbox, by file name: a test puts ideas there as the phone would.
const INBOX_KEY = "todoom-inbox";
const readInboxStore = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(INBOX_KEY) ?? "{}");
  } catch {
    return {};
  }
};

// The phone summaries, by name.
const READING_KEY = "todoom-reading";
const readReading = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(READING_KEY) ?? "{}");
  } catch {
    return {};
  }
};

// Snapshots, by name: in the browser they live next to the files.
const SNAP_KEY = "todoom-snapshots";
const readSnapshots = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(SNAP_KEY) ?? "{}");
  } catch {
    return {};
  }
};
const writeSnapshots = (all: Record<string, string>) => localStorage.setItem(SNAP_KEY, JSON.stringify(all));

// The local trash of the browser backend (TOD-260): in localStorage too, apart from the data.
const TRASH_KEY = "todoom-trash";
interface BrowserTrashed {
  entry: Omit<TrashEntry, "name">;
  fs: Record<string, string>;
  attachments: Record<string, string>;
}
function readTrash(): Record<string, BrowserTrashed> {
  try {
    return JSON.parse(localStorage.getItem(TRASH_KEY) ?? "{}") as Record<string, BrowserTrashed>;
  } catch {
    return {};
  }
}
function browserTrashEntries(prune: boolean): TrashEntry[] {
  const all = readTrash();
  if (prune) {
    const gone = trashToPrune(Object.entries(all).map(([name, t]) => ({ ...t.entry, name })));
    for (const name of gone) delete all[name];
    if (gone.length) localStorage.setItem(TRASH_KEY, JSON.stringify(all));
  }
  return Object.entries(all)
    .map(([name, t]) => parseTrashEntry(name, JSON.stringify(t.entry)))
    .filter((e): e is TrashEntry => !!e)
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}
function keepInBrowserTrash(path: string, tag: TrashTag, fs: Record<string, string>, files: Record<string, string>) {
  const under = (key: string) => key === path || key.startsWith(path + "/");
  const all = readTrash();
  const before = all[tag.group];
  const taken = Object.fromEntries(Object.entries(fs).filter(([k]) => under(k)));
  const attached = Object.fromEntries(Object.entries(files).filter(([k]) => under(k)));
  if (!before && !Object.keys(taken).length && !Object.keys(attached).length) return;
  const paths = [...new Set([...(before?.entry.paths ?? []), path])];
  const first = trashKindOf(paths[0]!);
  const size = [...Object.values(taken), ...Object.values(attached)].reduce((n, v) => n + v.length, before?.entry.size ?? 0);
  all[tag.group] = {
    entry: { kind: kindOfPaths(paths), label: clipLabel(before?.entry.label || tag.label), boardId: first.boardId, cardId: first.cardId, deletedAt: before?.entry.deletedAt ?? new Date().toISOString(), by: { host: "navigateur" }, paths, size },
    fs: { ...before?.fs, ...taken },
    attachments: { ...before?.attachments, ...attached },
  };
  localStorage.setItem(TRASH_KEY, JSON.stringify(all));
}

function readFs(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(FS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeFs(fs: Record<string, string>) {
  localStorage.setItem(FS_KEY, JSON.stringify(fs));
}

/** What a test says gh or glab answered, with the application's questions about the host and the repository. */
function forgeOutput(store: string, forge: string, host: string, path: string, suffix = ""): string {
  // The same rule as the app: a host other than the default ones is asked first.
  const choice = readForgeHosts()[host];
  if (!["github.com", "gitlab.com"].includes(host) && choice !== true) throw new Error(`${choice === false ? "refused" : "unapproved"}:${host}`);
  const repo = `${host}/${path}`.toLowerCase();
  const repoChoice = readForgeRepos()?.[`${forge}:${repo}`];
  if (repoChoice !== true) throw new Error(`${repoChoice === false ? "refusedrepo" : "unapprovedrepo"}:${repo}`);
  const all = JSON.parse(localStorage.getItem(store) ?? "{}") as Record<string, string>;
  const output = all[`${forge}:${host}/${path}${suffix}`];
  if (output === undefined) throw new Error("desktop");
  if (output.startsWith("error:")) throw new Error(output.slice(6));
  return output;
}

const browserBackend: Backend = {
  kind: "browser",
  getDataDir: async () => t("dev.browserDataDir"),
  setDataDir: async () => {},
  suggestDataDir: async () => null,
  pickFolder: async () => null,
  hostname: async () => "navigateur",
  // The archive kept apart is not part of a load (TOD-122).
  loadAll: async () => ({
    files: Object.entries(readFs())
      .filter(([path]) => !isCold(path))
      .map(([path, content]) => ({ path, content })),
    pending: [],
  }),
  write: async (path, content, expected) => {
    const fs = readFs();
    // A file with a date was expected and is gone: writing would bring it back (TOD-224).
    if (!(path in fs) && expected) return "";
    // Same rule as the desktop backend: never overwrite a file that isn't valid JSON.
    if (path in fs) {
      try {
        JSON.parse(fs[path]);
      } catch {
        throw new Error(t("error.unreadable", { path }));
      }
      if (expected !== undefined && ((JSON.parse(fs[path]) as { updatedAt?: string }).updatedAt ?? "") !== expected) return fs[path];
    }
    fs[path] = content;
    writeFs(fs);
  },
  remove: async (path, trash) => {
    const fs = readFs();
    const files = readAttachments();
    const under = (key: string) => key === path || key.startsWith(path + "/");
    if (trash && isTrashPath(path)) keepInBrowserTrash(path, trash, fs, files);
    for (const key of Object.keys(fs)) if (under(key)) delete fs[key];
    for (const key of Object.keys(files)) if (under(key)) delete files[key];
    writeFs(fs);
    localStorage.setItem(ATTACH_KEY, JSON.stringify(files));
  },
  listLocalTrash: async () => browserTrashEntries(true),
  restoreLocalTrash: async (name) => {
    const all = readTrash();
    const stored = all[name];
    if (!stored) throw new Error(`${name} ?`);
    const fs = readFs();
    const files = readAttachments();
    const there = [...Object.keys(stored.fs).filter((p) => p in fs), ...Object.keys(stored.attachments).filter((p) => p in files)];
    if (there.length) throw new Error(t("localTrash.there", { path: there[0]! }));
    Object.assign(fs, stored.fs);
    Object.assign(files, stored.attachments);
    writeFs(fs);
    localStorage.setItem(ATTACH_KEY, JSON.stringify(files));
    delete all[name];
    localStorage.setItem(TRASH_KEY, JSON.stringify(all));
    return { restored: name, label: stored.entry.label, files: Object.keys(stored.fs).length + Object.keys(stored.attachments).length };
  },
  emptyLocalTrash: async (name) => {
    const all = readTrash();
    if (name) delete all[name];
    localStorage.setItem(TRASH_KEY, JSON.stringify(name ? all : {}));
  },
  onChange: async (cb) => {
    const handler = (e: StorageEvent) => e.key === FS_KEY && cb();
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  },
  setLanguage: async () => {},
  writeAttachment: async (path, data) => {
    const files = readAttachments();
    if (path in files) throw new Error(`${path} existe déjà`);
    files[path] = data;
    localStorage.setItem(ATTACH_KEY, JSON.stringify(files));
  },
  readAttachment: async (path) => {
    const data = readAttachments()[path];
    if (data === undefined) throw new Error(`${path} introuvable`);
    return data;
  },
  hasAttachment: async (path) => path in readAttachments(),
  putAwayConflict: async (path) => {
    const fs = readFs();
    if (!(path in fs)) return;
    const away = conflictDestination(path, Date.now());
    if (!away) throw new Error(`${path} n'est pas une copie de conflit`);
    fs[away] = fs[path];
    delete fs[path];
    writeFs(fs);
  },
  revealAttachment: async () => {},
  saveExport: downloadExport,
  // Kept apart from the data files: they aren't JSON, a load would report them.
  listReading: async () => Object.keys(readReading()),
  writeReading: async (name, content) => localStorage.setItem(READING_KEY, JSON.stringify({ ...readReading(), [name]: content })),
  removeReading: async (name) => {
    const all = readReading();
    delete all[name];
    localStorage.setItem(READING_KEY, JSON.stringify(all));
  },
  listInbox: async () => Object.entries(readInboxStore()).map(([name, content]) => ({ name, size: content.length })),
  readInbox: async (name) => {
    const content = readInboxStore()[name];
    if (content === undefined) throw new Error(`${name} introuvable`);
    return content;
  },
  removeInbox: async (name) => {
    const all = readInboxStore();
    delete all[name];
    localStorage.setItem(INBOX_KEY, JSON.stringify(all));
  },
  // No gh or glab in a browser: a test puts their output in localStorage, by "forge:host/path".
  logReviewPass: async () => {},
  listReviews: async (forge, host, path) => forgeOutput("todoom-reviews", forge, host, path),
  // The same for the CI (TOD-285): "forge:host/path", then "#run" for a run's jobs, "@workflow" for past runs.
  readCi: async (forge, host, path, what, id) => forgeOutput("todoom-ci", forge, host, path, what === "jobs" ? `#${id}` : what === "past" ? `@${id ?? ""}` : what === "branches" ? "!branches" : what === "approvals" ? `!approvals${id}` : ""),
  // WordPress.org refuses a page's questions: a test puts its answers there, by "name#what".
  readPlugin: async (slug, what) => {
    const choice = readForgeRepos()?.[pluginKey(slug)];
    if (choice !== true) throw new Error(`${choice === false ? "refusedrepo" : "unapprovedrepo"}:wordpress.org/${slug}`);
    const output = (JSON.parse(localStorage.getItem("todoom-plugins") ?? "{}") as Record<string, string>)[`${slug}#${what}`];
    if (output === undefined) throw new Error("desktop");
    if (output.startsWith("error:")) throw new Error(output.slice(6));
    return output;
  },
  // The same for an SVN repository, by "host/path".
  readSvn: async (host, path) => {
    const choice = readForgeRepos()?.[svnKey({ host, path })];
    if (choice !== true) throw new Error(`${choice === false ? "refusedrepo" : "unapprovedrepo"}:${host}/${path}`);
    const output = (JSON.parse(localStorage.getItem("todoom-svn") ?? "{}") as Record<string, string>)[`${host}/${path}`];
    if (output === undefined) throw new Error("desktop");
    if (output.startsWith("error:")) throw new Error(output.slice(6));
    return output;
  },
  forgeHosts: async () => readForgeHosts(),
  setForgeHost: async (host, allowed) => localStorage.setItem(FORGE_HOSTS_KEY, JSON.stringify({ ...readForgeHosts(), [host]: allowed })),
  forgeRepos: async () => readForgeRepos(),
  setForgeRepos: async (repos, allowed) =>
    localStorage.setItem(FORGE_REPOS_KEY, JSON.stringify({ ...readForgeRepos(), ...Object.fromEntries(repos.map((r) => [r, allowed])) })),
  localSettings: async () => localStorage.getItem(LOCAL_SETTINGS_KEY),
  saveLocalSettings: async (content) => {
    const parsed = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not a JSON object");
    localStorage.setItem(LOCAL_SETTINGS_KEY, content);
  },
  agentApprovals: async () => localStorage.getItem("todoom-agent-approvals"),
  saveAgentApprovals: async (content) => localStorage.setItem("todoom-agent-approvals", content),
  // What a test says of Google Drive; none in a browser otherwise.
  driveStatus: async () => ({ folder: false, running: null, installed: false, ...JSON.parse(localStorage.getItem(DRIVE_KEY) ?? "{}") }),
  startDrive: async () => localStorage.setItem(DRIVE_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(DRIVE_KEY) ?? "{}"), running: true })),
  listSnapshots: async () =>
    Object.entries(readSnapshots())
      .map(([name, content]) => ({ name, size: content.length }))
      .sort((a, b) => b.name.localeCompare(a.name)),
  takeSnapshot: async (name) => {
    const files = Object.entries(readFs()).map(([path, content]) => ({ path, content }));
    writeSnapshots({ ...readSnapshots(), [name]: JSON.stringify(snapshotOf(files, "navigateur")) });
    return true;
  },
  checkSnapshot: async (name) => {
    const raw = readSnapshots()[name];
    if (raw === undefined) throw new Error(`${name} introuvable`);
    return checkSnapshot(raw);
  },
  deleteSnapshot: async (name) => {
    const all = readSnapshots();
    delete all[name];
    writeSnapshots(all);
  },
  restoreSnapshot: async (name) => {
    const raw = readSnapshots()[name];
    if (raw === undefined) throw new Error(`${name} introuvable`);
    const files = readFs();
    const plan = restorePlan(JSON.parse(raw), Object.keys(files));
    for (const path of plan.remove) delete files[path];
    for (const [path, content] of plan.write) files[path] = content;
    writeFs(files);
    return { written: plan.write.length, removed: plan.remove.length, skipped: plan.skipped };
  },
  readArchive: async (boardId) =>
    Object.entries(readFs())
      .filter(([path]) => isCold(path) && (!boardId || path.startsWith(`boards/${boardId}/archive/`)))
      .map(([path, content]) => ({ path, content })),
  readConflicts: async () =>
    Object.entries(readFs())
      .filter(([path]) => /^boards\/[^/]+\/conflicts\/[^/]+\.json$/.test(path))
      .map(([path, content]) => ({ path, content })),
  archiveCardFiles: async (boardId, cardId, back) => {
    const fs = readFs();
    const card = fs[`boards/${boardId}/cards/${cardId}.json`];
    if (!back && card !== undefined && !JSON.parse(card).archivedAt) throw new Error(`${cardId} n'est pas archivée`);
    moveInMap(fs, boardId, cardId, back);
    writeFs(fs);
    const files = readAttachments();
    moveInMap(files, boardId, cardId, back);
    localStorage.setItem(ATTACH_KEY, JSON.stringify(files));
  },
  moveCardToBoard: async (from, to, cardId, content, expected) => {
    const fs = readFs();
    const moved = moveToBoardInMap(fs, from, to, cardId, content, expected);
    if (typeof moved === "string") return moved;
    writeFs(fs);
    const files = readAttachments();
    moveToBoardInMap(files, from, to, cardId);
    localStorage.setItem(ATTACH_KEY, JSON.stringify(files));
    return null;
  },
};

// Outside a browser (the tests, the todoom command) there is no window: not Tauri.
export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// A page served by `todoom serve` says so in its head (server/serve.ts).
export const isServed = typeof document !== "undefined" && document.querySelector('meta[name="todoom-server"]') !== null;

export const backend: Backend = isTauri ? tauriBackend : isServed ? createHttpBackend() : browserBackend;
