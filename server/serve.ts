// `todoom serve`: Todoom in a browser (TOD-144). Serves the built interface and
// an API that is the app's Backend interface over HTTP, on the same data folder.
//
// Security: listens on this computer only; any other address needs a token (and
// HTTPS from a reverse proxy). A web page the user visits can reach 127.0.0.1,
// so the Host and Origin of every request are checked (DNS rebinding, cross-site
// requests), and the API only answers requests carrying its own header.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { extname, join } from "node:path";
import * as files from "./files";
import { followFolder } from "./follow";

export interface ServeOptions {
  /** The data folder. */
  dataDir: string;
  /** The built interface (npm run build). */
  staticDir: string;
  /** Snapshots and this server's settings: never in the data folder. */
  stateDir: string;
  /** Address to listen on. */
  host: string;
  port: number;
  /** Password asked by the browser (any user name). Required outside this computer. */
  token?: string;
  /** Host names accepted besides this computer's own, for a reverse proxy. */
  allowedHosts?: string[];
  /** The name this server signs with: never the desktop app's, they would write the same files. */
  name?: string;
  /** How often the folder is listed for changes made elsewhere, as long as the system doesn't tell them. */
  pollMs?: number;
  /** How long a wrong password waits for its answer (TOD-242). */
  refusalMs?: number;
}

export const MIN_TOKEN = 16;
/** Open pages told of the changes, at most: each keeps a connection open (TOD-242). */
export const MAX_CLIENTS = 50;
/** Wrong passwords waiting for their answer, at most: past it they are refused at once, untried. */
export const MAX_REFUSALS = 20;
const LOOPBACK = ["127.0.0.1", "::1", "localhost"];
export const isLoopback = (host: string) => LOOPBACK.includes(host);

export function defaultStateDir(): string {
  const app = "fr.devsecopsforce.todoom";
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), app, "server");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", app, "server");
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), app, "server");
}

export const defaultName = () => `${hostname()}-web`;

export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'";

const HEADERS = {
  "Content-Security-Policy": CSP,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

const digest = (s: string) => createHash("sha256").update(s).digest();

/** HTTP Basic: the browser asks, and sends it with the page, the API and the events. */
function authorized(req: IncomingMessage, token: string): boolean {
  const [scheme, value] = (req.headers.authorization ?? "").split(" ");
  if (scheme !== "Basic" || !value) return false;
  const decoded = Buffer.from(value, "base64").toString("utf8");
  return timingSafeEqual(digest(decoded.slice(decoded.indexOf(":") + 1)), digest(token));
}

/** The host name of a Host header, without its port. */
const hostOf = (header: string) => (header.startsWith("[") ? header.slice(1, header.indexOf("]")) : header.split(":")[0]).toLowerCase();

function body(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        fail(new files.Refused("Requête trop grosse", "Request too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

const MB = 1024 * 1024;
// A JSON string may double a file's size once escaped; snapshots and attachments are bigger.
const LIMITS: Record<string, number> = { writeAttachment: 15 * MB };
const DEFAULT_LIMIT = 12 * MB;

/** `changes`: the files or folders the call wrote or removed, relative to the data folder; ALL when it may be any of them. */
type Method = { run: (args: unknown[]) => unknown; changes?: (args: unknown[]) => string[] | typeof ALL };
const ALL = "all";
const thePath = ([path]: unknown[]) => [str(path)];
const cardFiles = (board: unknown, card: unknown) => [`boards/${str(board)}/cards/${str(card)}.json`, ...["comments", "history", "attachments"].map((dir) => `boards/${str(board)}/${dir}/${str(card)}`)];

const str = (v: unknown): string => {
  if (typeof v !== "string") throw new files.Refused("Argument invalide", "Invalid argument");
  return v;
};
const optional = (v: unknown) => (v === null || v === undefined ? undefined : str(v));

function methods(o: ServeOptions, loader: ReturnType<typeof files.createLoader>): Record<string, Method> {
  const root = o.dataDir;
  const state = o.stateDir;
  return {
    getDataDir: { run: () => root },
    hostname: { run: () => o.name ?? defaultName() },
    loadAll: { run: ([since]) => loader.load(optional(since)) },
    write: { run: ([path, content, expected]) => files.writeData(root, str(path), str(content), optional(expected)), changes: thePath },
    remove: { run: ([path, trash]) => files.removeData(root, str(path), trash, state, o.name ?? defaultName()), changes: thePath },
    listLocalTrash: { run: () => files.localTrash(root, state).list() },
    restoreLocalTrash: { run: ([name]) => files.restoreLocalTrash(root, state, str(name)), changes: () => ALL },
    emptyLocalTrash: { run: ([name]) => files.emptyLocalTrash(root, state, optional(name)) },
    writeAttachment: { run: ([path, data]) => files.writeAttachment(root, str(path), str(data)), changes: thePath },
    readAttachment: { run: ([path]) => files.readAttachment(root, str(path)) },
    hasAttachment: { run: ([path]) => files.hasAttachment(root, str(path)) },
    putAwayConflict: { run: ([path]) => files.putAwayConflict(root, str(path)), changes: thePath },
    listReading: { run: () => files.listReading(root) },
    writeReading: { run: ([name, content]) => files.writeReading(root, str(name), str(content)) },
    removeReading: { run: ([name]) => files.removeReading(root, str(name)) },
    listInbox: { run: () => files.listInbox(root) },
    readInbox: { run: ([name]) => files.readInbox(root, str(name)) },
    removeInbox: { run: ([name]) => files.removeInbox(root, str(name)), changes: ([name]) => [`${files.INBOX_DIR}/${str(name)}`] },
    localSettings: { run: () => files.readLocalSettings(state) },
    saveLocalSettings: { run: ([content]) => files.saveLocalSettings(state, str(content)) },
    listSnapshots: { run: () => files.listSnapshots(state) },
    takeSnapshot: { run: ([name]) => files.takeSnapshot(root, state, loader, str(name), o.name ?? defaultName()) },
    checkSnapshot: { run: ([name]) => files.checkSnapshot(state, str(name)) },
    deleteSnapshot: { run: ([name]) => files.deleteSnapshot(state, str(name)) },
    restoreSnapshot: { run: ([name]) => files.restoreSnapshot(root, state, str(name)), changes: () => ALL },
    readArchive: { run: ([board]) => files.readArchive(root, optional(board)) },
    readConflicts: { run: () => files.readConflicts(root) },
    archiveCardFiles: { run: ([board, card, back]) => files.archiveCardFiles(root, str(board), str(card), back === true), changes: ([board, card]) => cardFiles(board, card) },
    moveCardToBoard: { run: ([from, to, card, content, expected]) => files.moveCardToBoard(root, str(from), str(to), str(card), str(content), str(expected)), changes: ([from, to, card]) => [...cardFiles(from, card), ...cardFiles(to, card)] },
  };
}

export function createTodoomServer(o: ServeOptions): Server {
  if (!isLoopback(o.host) && !o.token) throw new Error(`Écouter sur ${o.host} ouvre Todoom au réseau : un jeton est obligatoire (TODOOM_TOKEN).`);
  if (o.token && o.token.length < MIN_TOKEN) throw new Error(`Jeton trop court : ${MIN_TOKEN} caractères au moins.`);
  const index = join(o.staticDir, "index.html");
  if (!existsSync(index)) throw new Error(`Interface introuvable : ${index}. Lance « npm run build » d'abord.`);

  const loader = files.createLoader(o.dataDir);
  const api = methods(o, loader);
  const hosts = new Set([...LOOPBACK, ...(o.allowedHosts ?? []).map((h) => h.toLowerCase())]);

  // The open pages, told when the folder changes under them.
  const clients = new Map<ServerResponse, string>();
  const tell = (except?: string) => {
    for (const [res, id] of clients) if (id !== except) res.write("data: changed\n\n");
  };
  const folder = followFolder(o.dataDir, tell, o.pollMs);

  function events(req: IncomingMessage, res: ServerResponse, id: string) {
    if (clients.size >= MAX_CLIENTS) return send(res, 503, { error: "Trop de pages ouvertes", errorEn: "Too many pages open" });
    res.writeHead(200, { ...HEADERS, "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.write(": open\n\n");
    folder.start();
    clients.set(res, id);
    req.on("close", () => {
      clients.delete(res);
      if (!clients.size) folder.stop();
    });
  }

  const send = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
  };

  async function call(req: IncomingMessage, res: ServerResponse, name: string) {
    // A custom header and a JSON type: another site can't send them without a preflight, which gets no leave.
    const client = req.headers["x-todoom"];
    if (typeof client !== "string" || !req.headers["content-type"]?.startsWith("application/json")) return send(res, 403, { error: "Requête refusée", errorEn: "Request refused" });
    const method = Object.hasOwn(api, name) ? api[name] : undefined;
    if (!method) return send(res, 404, { error: "Méthode inconnue", errorEn: "Unknown method" });
    try {
      const args: unknown = JSON.parse(await body(req, LIMITS[name] ?? DEFAULT_LIMIT));
      if (!Array.isArray(args)) throw new files.Refused("Argument invalide", "Invalid argument");
      const result = await method.run(args);
      if (method.changes) {
        const touched = method.changes(args);
        loader.forget(touched === ALL ? undefined : touched);
        // The page that wrote knows already; the others are told now, not at the next look.
        if (touched !== ALL) folder.wrote(touched);
        tell(client);
      }
      send(res, 200, { result: result ?? null });
    } catch (e) {
      // Only Todoom's own refusals go to the page; anything else stays in the server's log.
      if (!(e instanceof files.Refused)) console.error(`${name} :`, e);
      if (!res.headersSent) send(res, 400, e instanceof files.Refused ? { error: e.message, errorEn: e.en } : { error: "Erreur du serveur Todoom (voir son journal)", errorEn: "Todoom server error (see its log)" });
    }
  }

  function asset(res: ServerResponse, path: string) {
    // Plain names only: no « .. », nothing hidden.
    const parts = path.split("/").filter(Boolean);
    if (parts.some((p) => !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(p))) return send(res, 404, { error: "Introuvable", errorEn: "Not found" });
    const file = parts.length ? join(o.staticDir, ...parts) : index;
    let content: Buffer | string;
    try {
      content = readFileSync(file); // a folder or a missing file throws
    } catch {
      return send(res, 404, { error: "Introuvable", errorEn: "Not found" });
    }
    // How the page knows it is served by this server (backend.ts).
    // And how a phone installs it as an app (TOD-264): the manifest is fetched with the password (use-credentials).
    if (file === index)
      content = content
        .toString("utf8")
        .replace(
          "<head>",
          '<head>\n    <meta name="todoom-server" content="1" />\n    <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />\n    <link rel="apple-touch-icon" href="/icon-192.png" />\n    <meta name="theme-color" content="#0e0d11" />',
        );
    res.writeHead(200, { ...HEADERS, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": file === index ? "no-store" : "max-age=3600" });
    res.end(content);
  }

  // A password is tried once a second at most by each of a few connections, whoever asks (TOD-242).
  let refusals = 0;
  function refuse(req: IncomingMessage, res: ServerResponse) {
    const answer = () => {
      res.writeHead(401, { ...HEADERS, "WWW-Authenticate": 'Basic realm="Todoom", charset="UTF-8"' });
      res.end();
    };
    // The browser's first request carries no password: it is asked for one at once.
    if (!req.headers.authorization) return answer();
    refusals++;
    const timer = setTimeout(answer, o.refusalMs ?? 1000);
    res.once("close", () => {
      clearTimeout(timer);
      refusals--;
    });
  }

  function handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host ?? "";
    if (!hosts.has(hostOf(host))) return send(res, 421, { error: "Nom d'hôte refusé (voir TODOOM_HOSTS)", errorEn: "Host name refused (see TODOOM_HOSTS)" });
    const origin = req.headers.origin;
    if (origin !== undefined && origin.replace(/^https?:\/\//, "").toLowerCase() !== host.toLowerCase()) return send(res, 403, { error: "Origine refusée", errorEn: "Origin refused" });
    const url = new URL(req.url ?? "/", "http://todoom");
    // For a container's health check: says nothing about the data.
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
    if (o.token && !authorized(req, o.token)) {
      if (req.headers.authorization && refusals >= MAX_REFUSALS) return send(res, 429, { error: "Trop d'essais de mot de passe", errorEn: "Too many password attempts" });
      return refuse(req, res);
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/")) return void call(req, res, url.pathname.slice(5));
    if (req.method !== "GET") return send(res, 405, { error: "Méthode refusée", errorEn: "Method refused" });
    if (url.pathname === "/api/events") return events(req, res, url.searchParams.get("client") ?? "");
    asset(res, url.pathname);
  }

  const server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch {
      // A malformed address, a file gone or locked: this request fails, the server stays.
      if (res.headersSent) res.destroy();
      else send(res, 400, { error: "Requête impossible", errorEn: "Bad request" });
    }
  });
  server.on("stopping", () => {
    for (const res of clients.keys()) res.end();
  });
  server.on("close", () => folder.stop());
  return server;
}

/**
 * Stops the server: no new request, the pages' event streams closed, and the requests
 * being answered left a second to finish. Each write is done in one go, so none is cut.
 */
export function stopServer(server: Server, graceMs = 1000): Promise<void> {
  return new Promise((done) => {
    server.close(() => {
      clearTimeout(timer);
      done();
    });
    server.emit("stopping");
    server.closeIdleConnections();
    const timer = setTimeout(() => server.closeAllConnections(), graceMs);
  });
}
