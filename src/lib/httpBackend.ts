// The Backend of a page served by `todoom serve` (TOD-144): the same operations
// over HTTP, on the server's data folder. What only the desktop app can do
// (choosing a folder, showing a file, gh and glab) does nothing here.

import type { Backend, Loaded, Restored } from "./backend";
import type { InboxFile } from "./inbox";
import type { SnapshotInfo } from "./snapshots";
import type { FileEntry } from "../types";
import { getLang, t } from "./i18n";

/** An export saved by the browser's own download. */
export async function downloadExport(fileName: string, content: string): Promise<boolean> {
  const url = URL.createObjectURL(new Blob([content], { type: fileName.endsWith(".csv") ? "text/csv" : "text/markdown" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export interface HttpDeps {
  fetch: typeof fetch;
  events: (url: string) => { onmessage: ((e: unknown) => void) | null; onopen: ((e: unknown) => void) | null; close: () => void };
  /** Tells this page's own writes apart from the others'. */
  clientId: string;
}

const browserDeps = (): HttpDeps => ({
  fetch: (...args) => fetch(...args),
  events: (url) => new EventSource(url) as unknown as ReturnType<HttpDeps["events"]>,
  // Not crypto.randomUUID: it is missing over plain HTTP outside localhost.
  clientId: Math.random().toString(36).slice(2),
});

export function createHttpBackend(deps: HttpDeps = browserDeps()): Backend {
  async function call<T>(method: string, ...args: unknown[]): Promise<T> {
    const res = await deps.fetch(`/api/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Todoom": deps.clientId },
      body: JSON.stringify(args),
    });
    const answer = (await res.json().catch(() => ({}))) as { result?: T; error?: string; errorEn?: string };
    // Refusals come in both languages (TOD-256): the interface's is shown.
    const error = getLang() === "en" ? (answer.errorEn ?? answer.error) : answer.error;
    if (!res.ok || error) throw new Error(error ?? t("error.server", { status: res.status }));
    return answer.result as T;
  }

  return {
    kind: "http",
    getDataDir: () => call<string | null>("getDataDir"),
    setDataDir: async () => {},
    suggestDataDir: async () => null,
    pickFolder: async () => null,
    hostname: () => call<string>("hostname"),
    loadAll: (since) => call<Loaded>("loadAll", since ?? null),
    write: (path, content, expected) => call("write", path, content, expected ?? null),
    remove: (path, trash) => call("remove", path, trash ?? null),
    listLocalTrash: () => call("listLocalTrash"),
    restoreLocalTrash: (name) => call("restoreLocalTrash", name),
    emptyLocalTrash: (name) => call("emptyLocalTrash", name ?? null),
    onChange: async (cb) => {
      const source = deps.events(`/api/events?client=${encodeURIComponent(deps.clientId)}`);
      source.onmessage = () => cb();
      // After a cut (server restarted, computer asleep), what happened meanwhile is read.
      let opened = false;
      source.onopen = () => {
        if (opened) cb();
        opened = true;
      };
      return () => source.close();
    },
    setLanguage: async () => {},
    writeAttachment: (path, data) => call("writeAttachment", path, data),
    readAttachment: (path) => call<string>("readAttachment", path),
    hasAttachment: (path) => call<boolean>("hasAttachment", path),
    putAwayConflict: (path) => call<void>("putAwayConflict", path),
    revealAttachment: async () => {},
    saveExport: downloadExport,
    listReading: () => call<string[]>("listReading"),
    writeReading: (name, content) => call("writeReading", name, content),
    removeReading: (name) => call("removeReading", name),
    listInbox: () => call<InboxFile[]>("listInbox"),
    readInbox: (name) => call<string>("readInbox", name),
    removeInbox: (name) => call("removeInbox", name),
    // No gh or glab on the server: the PR/MR panel is hidden.
    logReviewPass: async () => {},
    listReviews: async () => {
      throw new Error("desktop");
    },
    readPlugin: async () => {
      throw new Error("desktop");
    },
    readSvn: async () => {
      throw new Error("desktop");
    },
    readCi: async () => {
      throw new Error("desktop");
    },
    forgeHosts: async () => ({}),
    setForgeHost: async () => {},
    forgeRepos: async () => ({}),
    setForgeRepos: async () => {},
    localSettings: () => call<string | null>("localSettings"),
    saveLocalSettings: (content) => call("saveLocalSettings", content),
    listSnapshots: () => call<SnapshotInfo[]>("listSnapshots"),
    takeSnapshot: (name) => call<boolean>("takeSnapshot", name),
    checkSnapshot: (name) => call("checkSnapshot", name),
    deleteSnapshot: (name) => call("deleteSnapshot", name),
    // An older server gives no skipped list.
    restoreSnapshot: async (name) => {
      const r = await call<Partial<Restored> & { written: number; removed: number }>("restoreSnapshot", name);
      return { ...r, skipped: r.skipped ?? [] };
    },
    readArchive: (boardId) => call<FileEntry[]>("readArchive", boardId ?? null),
    readConflicts: () => call<FileEntry[]>("readConflicts"),
    archiveCardFiles: (boardId, cardId, back) => call("archiveCardFiles", boardId, cardId, back),
    moveCardToBoard: (from, to, cardId, content, expected) => call<string | null>("moveCardToBoard", from, to, cardId, content, expected),
  };
}
