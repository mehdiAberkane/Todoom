import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createTodoomServer, MAX_CLIENTS, MAX_REFUSALS, type ServeOptions, stopServer } from "./serve";
import { createLoader, readArchive, readConflicts, writeData } from "./files";
import { followFolder } from "./follow";
import { setLang } from "../src/lib/i18n";
import { createHttpBackend, type HttpDeps } from "../src/lib/httpBackend";

const temp = mkdtempSync(join(tmpdir(), "todoom-serve-"));
const dataDir = join(temp, "data");
const staticDir = join(temp, "dist");
const stateDir = join(temp, "state");
mkdirSync(join(dataDir, "boards"), { recursive: true });
mkdirSync(join(staticDir, "assets"), { recursive: true });
writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><head>\n<title>Todoom</title></head></html>");
writeFileSync(join(staticDir, "assets", "app.js"), "1;");
writeFileSync(join(temp, "secret.txt"), "secret");

const options: ServeOptions = { dataDir, staticDir, stateDir, host: "127.0.0.1", port: 0, name: "pc-web", pollMs: 20, refusalMs: 5 };
const servers: Server[] = [];
async function start(over: Partial<ServeOptions> = {}) {
  const server = createTodoomServer({ ...options, ...over });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return (server.address() as AddressInfo).port;
}

/** A raw request: fetch would not let the Host header be chosen. */
function raw(port: number, path: string, headers: Record<string, string> = {}, method = "GET", body?: string) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => done({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

const API = { "content-type": "application/json", "x-todoom": "test" };

/** The page's backend, talking to the real server; its events are read from the stream. */
function backendFor(port: number, clientId: string) {
  const deps: HttpDeps = {
    clientId,
    fetch: (url, init) => fetch(`http://127.0.0.1:${port}${String(url)}`, init),
    events: (url) => {
      const source: ReturnType<HttpDeps["events"]> = { onmessage: null, onopen: null, close: () => req.destroy() };
      const req = request({ host: "127.0.0.1", port, path: url }, (res) => {
        source.onopen?.(null);
        res.on("data", (c) => String(c).startsWith("data:") && source.onmessage?.(null));
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      return source;
    },
  };
  return createHttpBackend(deps);
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

let port: number;
beforeAll(async () => {
  port = await start();
});
afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  rmSync(temp, { recursive: true, force: true });
});

describe("todoom serve (TOD-144)", () => {
  it("serves the interface marked as served, with the content security policy", async () => {
    const page = await raw(port, "/");
    expect(page.status).toBe(200);
    expect(page.body).toContain('<meta name="todoom-server" content="1" />');
    // Installable from a phone (TOD-264): the manifest, fetched with the password.
    expect(page.body).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
    expect(String(page.headers["content-security-policy"])).toContain("script-src 'self'");
    expect((await raw(port, "/assets/app.js")).headers["content-type"]).toContain("javascript");
  });

  it("serves nothing outside the interface's folder", async () => {
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/.env"]) {
      expect((await raw(port, path)).body, path).not.toContain("secret");
    }
  });

  it("stays up after a malformed address", async () => {
    expect((await raw(port, "//")).status).toBe(400);
    expect((await raw(port, "/health")).status).toBe(200);
  });

  it("refuses another host name, another origin, and an API call without its header", async () => {
    expect((await raw(port, "/", { host: "evil.example" })).status).toBe(421);
    expect((await raw(port, "/api/getDataDir", { ...API, origin: "https://evil.example" }, "POST", "[]")).status).toBe(403);
    expect((await raw(port, "/api/getDataDir", { "content-type": "text/plain" }, "POST", "[]")).status).toBe(403);
    expect((await raw(port, "/api/getDataDir", { ...API, origin: `http://127.0.0.1:${port}` }, "POST", "[]")).status).toBe(200);
    expect((await raw(port, "/api/constructor", API, "POST", "[]")).status).toBe(404);
  });

  it("refuses to listen to the network without a token, and a short token", () => {
    expect(() => createTodoomServer({ ...options, host: "0.0.0.0" })).toThrow(/jeton/);
    expect(() => createTodoomServer({ ...options, token: "short" })).toThrow(/trop court/);
  });

  it("asks for the token when there is one, but not for the health check", async () => {
    const token = "a-long-test-token-0123456789";
    const locked = await start({ token });
    const refused = await raw(locked, "/");
    expect(refused.status).toBe(401);
    expect(refused.headers["www-authenticate"]).toContain("Basic");
    const basic = (t: string) => ({ authorization: `Basic ${Buffer.from(`me:${t}`).toString("base64")}` });
    expect((await raw(locked, "/", basic("wrong-token-wrong-token"))).status).toBe(401);
    expect((await raw(locked, "/", basic(token))).status).toBe(200);
    expect((await raw(locked, "/health")).status).toBe(200);
  });

  it("writes, loads and removes the data files in the folder, under its own name", async () => {
    const b = backendFor(port, "a");
    expect(await b.getDataDir()).toBe(dataDir);
    expect(await b.hostname()).toBe("pc-web");
    await b.write("boards/b1/board.json", '{"id":"b1"}');
    expect(readFileSync(join(dataDir, "boards", "b1", "board.json"), "utf8")).toBe('{"id":"b1"}');
    const first = await b.loadAll();
    expect(first.files.map((f) => f.path)).toContain("boards/b1/board.json");
    expect((await b.loadAll(first.revision)).unchanged).toBe(true);
    await b.remove("boards/b1");
    expect(existsSync(join(dataDir, "boards", "b1"))).toBe(false);
  });

  it("copies what is deleted for good into its local trash, and puts it back (TOD-260)", async () => {
    const b = backendFor(port, "a");
    await b.write("boards/b1/board.json", '{"id":"b1"}');
    await b.write("boards/b1/cards/c1.json", '{"id":"c1"}');
    const trash = { group: "2026-12-21_10-00-00_g1", label: "TOD-1 « Carte »" };
    await b.remove("boards/b1/cards/c1.json", trash);
    const [entry] = await b.listLocalTrash();
    expect(entry).toMatchObject({ name: trash.group, kind: "card", label: trash.label, by: { host: "pc-web" } });
    expect((await b.loadAll()).files.map((f) => f.path)).not.toContain("boards/b1/cards/c1.json");
    await b.restoreLocalTrash(entry!.name);
    expect((await b.loadAll()).files.map((f) => f.path)).toContain("boards/b1/cards/c1.json");
    await b.remove("boards/b1", { group: "2026-12-21_10-00-01_g2", label: "x" });
    await b.emptyLocalTrash();
    expect(await b.listLocalTrash()).toEqual([]);
  });

  it("says a refusal in the interface's language (TOD-256)", async () => {
    const b = backendFor(port, "en");
    setLang("en");
    try {
      await expect(b.remove("settings.json")).rejects.toThrow("Deletion refused: settings.json is neither a Todoom card nor a board.");
      await expect(b.checkSnapshot("nope.json")).rejects.toThrow(/not found|Invalid/);
    } finally {
      setLang("fr");
    }
  });

  it("refuses paths that are not Todoom's, and never overwrites an unreadable file", async () => {
    const b = backendFor(port, "a");
    for (const path of ["../secret.json", "boards/../settings.json", "boards/b1/other.json", "C:/x.json", "boards\\b1\\board.json"]) {
      await expect(b.write(path, "{}"), path).rejects.toThrow();
    }
    await expect(b.remove("settings.json")).rejects.toThrow(/refusée/);
    mkdirSync(join(dataDir, "boards", "bad", "cards"), { recursive: true });
    writeFileSync(join(dataDir, "boards", "bad", "cards", "c1.json"), "{half");
    await expect(b.write("boards/bad/cards/c1.json", "{}")).rejects.toThrow(/illisible/);
    expect(readFileSync(join(dataDir, "boards", "bad", "cards", "c1.json"), "utf8")).toBe("{half");
  });

  it("goes through no link out of the folder", async () => {
    mkdirSync(join(temp, "outside"), { recursive: true });
    mkdirSync(join(dataDir, "boards", "linked"), { recursive: true });
    // A junction on Windows: no privilege needed.
    symlinkSync(join(temp, "outside"), join(dataDir, "boards", "linked", "cards"), "junction");
    await expect(backendFor(port, "a").write("boards/linked/cards/c1.json", "{}")).rejects.toThrow(/lien/);
    expect(existsSync(join(temp, "outside", "c1.json"))).toBe(false);
  });

  it("keeps attachments, summaries, the inbox, settings and snapshots", async () => {
    const b = backendFor(port, "a");
    const path = "boards/b2/attachments/c1/a1-note.txt";
    await b.writeAttachment(path, Buffer.from("hello").toString("base64"));
    expect(Buffer.from(await b.readAttachment(path), "base64").toString()).toBe("hello");
    await expect(b.writeAttachment(path, "aGk=")).rejects.toThrow(/existe/);
    await expect(b.readAttachment("settings.json")).rejects.toThrow(/refusée/);

    await b.writeReading("Semaine.md", "# ok");
    expect(await b.listReading()).toEqual(["Semaine.md"]);
    // The same text again leaves the file alone (TOD-315).
    const summary = join(dataDir, "lecture", "Semaine.md");
    utimesSync(summary, 1_000, 1_000);
    await b.writeReading("Semaine.md", "# ok");
    expect(statSync(summary).mtimeMs).toBe(1_000_000);
    await b.writeReading("Semaine.md", "# changed");
    expect(statSync(summary).size).toBe("# changed".length);
    await expect(b.writeReading("../x.md", "no")).rejects.toThrow();
    await b.removeReading("Semaine.md");

    expect(await b.listInbox()).toEqual([]);
    writeFileSync(join(dataDir, "boîte de réception", "idee.txt"), "Une idée");
    expect(await b.readInbox("idee.txt")).toBe("Une idée");
    await b.removeInbox("idee.txt");
    expect(await b.listInbox()).toEqual([]);

    expect(await b.localSettings()).toBeNull();
    await b.saveLocalSettings('{"language":"en"}');
    expect(await b.localSettings()).toBe('{"language":"en"}');
    await expect(b.saveLocalSettings("[1]")).rejects.toThrow(/objet/);

    // A snapshot as another program left it on the disk.
    const plant = (name: string, content: string) => {
      mkdirSync(join(stateDir, "snapshots"), { recursive: true });
      writeFileSync(join(stateDir, "snapshots", `${name}.json`), content);
    };
    await b.write("boards/b3/board.json", '{"id":"b3","v":1}');
    plant("2026-12-07", JSON.stringify({ files: { "boards/b3/board.json": '{"id":"b3","v":1}' } }));
    expect((await b.listSnapshots()).map((s) => s.name)).toEqual(["2026-12-07"]);
    await b.write("boards/b3/board.json", '{"id":"b3","v":2}');
    await b.write("boards/b3/cards/new.json", "{}");
    expect((await b.restoreSnapshot("2026-12-07")).written).toBe(1);
    expect(readFileSync(join(dataDir, "boards", "b3", "board.json"), "utf8")).toContain('"v":1');
    expect(existsSync(join(dataDir, "boards", "b3", "cards", "new.json"))).toBe(false);
    // Cut short (a folder where a file goes), a restore removes nothing (TOD-150).
    await b.write("boards/b3/cards/new.json", "{}");
    mkdirSync(join(dataDir, "boards", "b3", "cards", "blocked.json"), { recursive: true });
    plant("2026-12-06", JSON.stringify({ files: { "boards/b3/cards/blocked.json": "{}" } }));
    await expect(b.restoreSnapshot("2026-12-06")).rejects.toThrow();
    expect(existsSync(join(dataDir, "boards", "b3", "cards", "new.json"))).toBe(true);
    rmSync(join(dataDir, "boards", "b3", "cards"), { recursive: true });
    await b.deleteSnapshot("2026-12-06");
    await b.write("boards/b3/cards/c1.json", "{}");
    mkdirSync(join(dataDir, "boards", "b3", "cards"), { recursive: true });
    writeFileSync(join(dataDir, "boards", "b3", "cards", "c1 (1).json"), "{}");
    await b.putAwayConflict("boards/b3/cards/c1 (1).json");
    expect(existsSync(join(dataDir, "boards", "b3", "cards", "c1 (1).json"))).toBe(false);
    expect((await b.loadAll()).files.some((f) => f.path.includes("/conflicts/"))).toBe(false);
    await expect(b.putAwayConflict("boards/b3/cards/c1.json")).rejects.toThrow(/copie de conflit/);
    rmSync(join(dataDir, "boards", "b3", "cards"), { recursive: true });
    expect(await b.hasAttachment("boards/b3/attachments/c1/a1-photo.png")).toBe(false);
    await b.writeAttachment("boards/b3/attachments/c1/a1-photo.png", "eA==");
    expect(await b.hasAttachment("boards/b3/attachments/c1/a1-photo.png")).toBe(true);
    plant("bad", JSON.stringify({ files: { "../out.json": "{}" } }));
    // A dry run says so without writing anything (TOD-259).
    await expect(b.checkSnapshot("bad")).rejects.toThrow(/sort du dossier/);
    expect(await b.checkSnapshot("2026-12-07")).toMatchObject({ files: 1, skipped: [] });
    await expect(b.restoreSnapshot("bad")).rejects.toThrow(/refusé/);
    await b.deleteSnapshot("bad");
    // A file with an unexpected name is left out and said, not a refusal (TOD-216).
    plant("odd", JSON.stringify({ files: { "boards/b3/board.json": '{"v":2}', "boards/b3/board (1).json": "{}" } }));
    const odd = await b.restoreSnapshot("odd");
    expect(odd.skipped).toEqual(["boards/b3/board (1).json"]);
    expect(existsSync(join(dataDir, "boards", "b3", "board (1).json"))).toBe(false);
    await b.deleteSnapshot("odd");
  });

  it("takes a snapshot itself, the archive in it, and restores it (TOD-253)", async () => {
    const b = backendFor(port, "a");
    await b.write("boards/b9/board.json", '{"id":"b9","v":1}');
    await b.write("boards/b9/archive/c1/card.json", '{"id":"c1"}');
    expect(await b.takeSnapshot("2026-12-21")).toBe(true);
    const made = JSON.parse(gunzipSync(readFileSync(join(stateDir, "snapshots", "2026-12-21.json.gz"))).toString());
    expect(made).toMatchObject({ version: 1, host: "pc-web" });
    expect(made.files["boards/b9/archive/c1/card.json"]).toBe('{"id":"c1"}');
    await b.write("boards/b9/board.json", '{"id":"b9","v":2}');
    await b.restoreSnapshot("2026-12-21");
    expect(readFileSync(join(dataDir, "boards", "b9", "board.json"), "utf8")).toBe('{"id":"b9","v":1}');
    await expect(b.takeSnapshot("../x")).rejects.toThrow(/invalide/);
    await b.deleteSnapshot("2026-12-21");
    rmSync(join(dataDir, "boards", "b9"), { recursive: true });
  });

  it("puts an archived card away and brings it back", async () => {
    const b = backendFor(port, "a");
    await b.write("boards/b4/cards/c1.json", '{"id":"c1","archivedAt":"2026-01-01T00:00:00.000Z"}');
    await b.write("boards/b4/comments/c1/m1.json", "{}");
    await b.archiveCardFiles("b4", "c1", false);
    expect((await b.readArchive("b4")).map((f) => f.path).sort()).toEqual(["boards/b4/archive/c1/card.json", "boards/b4/archive/c1/comments/m1.json"]);
    await b.archiveCardFiles("b4", "c1", true);
    expect(existsSync(join(dataDir, "boards", "b4", "comments", "c1", "m1.json"))).toBe(true);
    expect(await b.readArchive()).toEqual([]);
    await b.write("boards/b4/cards/c2.json", '{"id":"c2"}');
    await expect(b.archiveCardFiles("b4", "c2", false)).rejects.toThrow(/pas archivée/);
  });

  it("moves a card to another board with what its old folder holds now (TOD-223)", async () => {
    const b = backendFor(port, "a");
    await b.write("boards/b5/cards/c1.json", '{"id":"c1","updatedAt":"2"}');
    await b.write("boards/b5/comments/c1/m1.json", "{}");
    // Changed meanwhile: given back, nothing moves.
    expect(await b.moveCardToBoard("b5", "b6", "c1", '{"id":"c1","boardId":"b6","updatedAt":"3"}', "1")).toContain('"updatedAt":"2"');
    expect(existsSync(join(dataDir, "boards", "b6", "cards", "c1.json"))).toBe(false);
    expect(await b.moveCardToBoard("b5", "b6", "c1", '{"id":"c1","boardId":"b6","updatedAt":"3"}', "2")).toBeNull();
    expect(existsSync(join(dataDir, "boards", "b6", "comments", "c1", "m1.json"))).toBe(true);
    expect(existsSync(join(dataDir, "boards", "b5", "cards", "c1.json"))).toBe(false);
    // A card naming another board, or a path for an id: refused.
    await expect(b.moveCardToBoard("b6", "b7", "c1", '{"id":"c1","boardId":"b8"}', "3")).rejects.toThrow(/invalide/);
    await expect(b.moveCardToBoard("b6", "..", "c1", '{"id":"c1"}', "3")).rejects.toThrow(/invalide/);
  });

  it("tells the other pages of a write, and every page of a change made on the disk", async () => {
    let own = 0;
    let other = 0;
    const a = backendFor(port, "page-a");
    const stopA = await a.onChange(() => own++);
    const stopB = await backendFor(port, "page-b").onChange(() => other++);
    await new Promise((r) => setTimeout(r, 100));
    await a.write("boards/b5/board.json", '{"id":"b5"}');
    await until(() => other === 1);
    expect(own).toBe(0);
    writeFileSync(join(dataDir, "boards", "b5", "board.json"), '{"id":"b5","by":"the desktop app"}');
    // Twice at most, when the file was seen before it was whole.
    await until(() => own >= 1 && other > own);
    stopA();
    stopB();
  });
});

describe("the server's loader and allow list", () => {
  it("reads again a file changed while an earlier load was reading it, once (TOD-196)", async () => {
    const root = mkdtempSync(join(tmpdir(), "todoom-loader-"));
    writeFileSync(join(root, "settings.json"), "{}");
    const reads: { done: (content: string) => void; failed: (e: Error) => void }[] = [];
    const loader = createLoader(root, 500, () => new Promise<string>((done, failed) => reads.push({ done, failed })));
    expect((await loader.load()).pending).toEqual(["settings.json"]);
    writeFileSync(join(root, "settings.json"), '{"language":"en"}');
    const second = loader.load();
    reads[0].done("{}");
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1].done('{"language":"en"}');
    expect((await second).files).toEqual([{ path: "settings.json", content: '{"language":"en"}' }]);

    // Never readable: one more read, then it is pending.
    writeFileSync(join(root, "settings.json"), '{"language":"fr" }');
    await loader.load();
    const last = loader.load();
    reads[2].failed(new Error("not yet"));
    await vi.waitFor(() => expect(reads).toHaveLength(4));
    reads[3].failed(new Error("not yet"));
    expect((await last).pending).toEqual(["settings.json"]);
    expect(reads).toHaveLength(4);
    rmSync(root, { recursive: true, force: true });
  });

  it("lists a file still being read as pending, then has it", async () => {
    const root = join(temp, "slow");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "settings.json"), "{}");
    let finish!: (s: string) => void;
    const loader = createLoader(root, 10, () => new Promise<string>((done) => (finish = done)));
    expect((await loader.load()).pending).toEqual(["settings.json"]);
    finish("{}");
    await new Promise((r) => setTimeout(r, 10));
    expect((await loader.load()).files).toHaveLength(1);
  });

  it("enters only Todoom's own folders (TOD-189)", async () => {
    const root = join(temp, "known");
    const put = (rel: string) => {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), "{}");
    };
    const known = ["settings.json", ".presence/PC.json", "boards/b1/board.json", "boards/b1/board (1).json", "boards/b1/info.json", "boards/b1/cards/c1.json", "boards/b1/cards/c1 (1).json",
      "boards/b1/cards/ma carte.json", "boards/b1/comments/c1/m1.json", "boards/b1/history/c1/PC.json", "boards/b1/attachments/c1/a1.json", "boards/b1/agents/PC-agent.json", "boards/b1 (1)/board.json"];
    const apart = ["boards/b1/archive/c2/card.json", "boards/b1/archive/c2/comments/m2.json"];
    for (const rel of [...known, ...apart, "package.json", "node_modules/x/package.json", "boards/x.json", "boards/b1/site/data/x.json", "boards/b1/cards/deep/x.json", "boards/b1/comments/x.json", "boards/b1/conflicts/c1 (1) 5.json"]) put(rel);
    const read: string[] = [];
    const reader = (path: string) => {
      read.push(path.slice(root.length + 1).replaceAll("\\", "/"));
      return Promise.resolve("{}");
    };
    await createLoader(root, 1000, reader).load();
    expect(read.sort()).toEqual([...known].sort());
    expect(readArchive(root).map((f) => f.path).sort()).toEqual(apart);
    expect(readConflicts(root)).toHaveLength(1);
    // Over the caps of a load, refused before anything is read (TOD-220).
    expect(() => readArchive(root, undefined, 1)).toThrow(/archive des tableaux dépasse 1 fichiers/);
    expect(() => readArchive(root, undefined, 100, 1)).toThrow(/rien n'en est lu/);
    expect(() => readConflicts(root, 0)).toThrow(/copies de conflit/);
  });

  it("refuses a folder too big with a message, instead of giving part of it (TOD-189)", async () => {
    const root = join(temp, "many");
    mkdirSync(join(root, "boards", "b", "cards"), { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(root, "boards", "b", "cards", `c${i}.json`), "{}");
    const reader = () => Promise.resolve("{}");
    await expect(createLoader(root, 1000, reader, 4).load()).rejects.toThrow(/trop gros/);
    await expect(createLoader(root, 1000, reader, 5, 9).load()).rejects.toThrow(/trop gros/);
    expect((await createLoader(root, 1000, reader, 5, 10).load()).files).toHaveLength(5);
  });

});

describe("a write made from a file gone since (TOD-224)", () => {
  it("gives back \"\" instead of bringing the file back; without a date expected, writes it", () => {
    const root = mkdtempSync(join(tmpdir(), "todoom-gone-"));
    const rel = "boards/b1/cards/c1.json";
    expect(writeData(root, rel, JSON.stringify({ id: "c1", updatedAt: "2" }), "1")).toBe("");
    expect(existsSync(join(root, "boards/b1/cards/c1.json"))).toBe(false);
    expect(writeData(root, rel, JSON.stringify({ id: "c1", updatedAt: "2" }), "")).toBeNull();
    expect(existsSync(join(root, "boards/b1/cards/c1.json"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("its limits (TOD-242)", () => {
  const basic = (password: string) => ({ authorization: `Basic ${Buffer.from(`me:${password}`).toString("base64")}` });
  const token = "a-long-enough-token";
  /** An open event stream, its status once answered, and its end. */
  const stream = (at: number) => {
    let ended: () => void;
    const end = new Promise<void>((done) => (ended = done));
    const status = new Promise<number>((done, fail) => {
      const req = request({ host: "127.0.0.1", port: at, path: "/api/events" }, (res) => {
        res.resume();
        res.on("close", () => ended());
        done(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end();
    });
    return { status, end };
  };

  it("answers a wrong password late, asks for one at once, and refuses past a few at a time", async () => {
    const at = await start({ token, refusalMs: 60_000 });
    expect((await raw(at, "/")).status).toBe(401);
    const waiting = Array.from({ length: MAX_REFUSALS }, () => {
      const req = request({ host: "127.0.0.1", port: at, path: "/", headers: basic("wrong") });
      req.on("error", () => {});
      req.end();
      return req;
    });
    let status = 0;
    // Refused at once only when all the places are taken: tries until then don't wait for their answer.
    while (status !== 429) {
      const tried = await Promise.race([raw(at, "/", basic("wrong")).then((r) => r.status), new Promise<number>((r) => setTimeout(r, 50, 0))]);
      status = tried;
    }
    // The right one is never held up.
    expect((await raw(at, "/", basic(token))).status).toBe(200);
    for (const req of waiting) req.destroy();
  });

  it("keeps a bounded number of open pages, and lets them go when it stops", async () => {
    const server = createTodoomServer(options);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const at = (server.address() as AddressInfo).port;
    const open = Array.from({ length: MAX_CLIENTS }, () => stream(at));
    expect(new Set(await Promise.all(open.map((s) => s.status)))).toEqual(new Set([200]));
    expect(await stream(at).status).toBe(503);
    // Without the streams closed, this would wait for the pages to leave.
    await stopServer(server, 60_000);
    await Promise.all(open.map((s) => s.end));
    await expect(raw(at, "/health")).rejects.toThrow();
  });

  it("reads again only the file just written (TOD-317)", async () => {
    const root = join(temp, "written");
    mkdirSync(join(root, "boards", "b", "cards"), { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(root, "boards", "b", "cards", `c${i}.json`), "{}");
    const read: string[] = [];
    const loader = createLoader(root, 1000, (path) => (read.push(basename(path)), Promise.resolve(readFileSync(path, "utf8"))));
    await loader.load();
    expect(read).toHaveLength(5);
    read.length = 0;
    writeData(root, "boards/b/cards/c2.json", "[]");
    loader.forget(["boards/b/cards/c2.json"]);
    expect((await loader.load()).files.find((f) => f.path.endsWith("c2.json"))?.content).toBe("[]");
    expect(read).toEqual(["c2.json"]);
    read.length = 0;
    loader.forget(["boards/b/cards"]);
    await loader.load();
    expect(read).toHaveLength(5);
  });

  // With the system telling what moves, and with the listing alone.
  for (const watching of [true, false])
    it(`tells what others change, not what the server wrote itself, ${watching ? "watching" : "listing"} (TOD-317)`, async () => {
      const root = mkdtempSync(join(tmpdir(), "todoom-follow-"));
      const card = (name: string) => join(root, "boards", "b", "cards", name);
      mkdirSync(join(root, "boards", "b", "cards"), { recursive: true });
      mkdirSync(join(root, "boîte de réception"));
      writeFileSync(card("c1.json"), "{}");
      let told = 0;
      // Watching: listed once at the start, so what is told comes from the system.
      // Its files are older than the start: one made as it starts is told, in doubt.
      await new Promise((r) => setTimeout(r, 30));
      const folder = followFolder(root, () => told++, watching ? 60_000 : 20, watching);
      folder.start();
      await new Promise((r) => setTimeout(r, 200));
      writeData(root, "boards/b/cards/c2.json", "{}");
      folder.wrote(["boards/b/cards/c2.json"]);
      mkdirSync(join(root, ".presence"));
      writeFileSync(join(root, ".presence", "PC.json"), "{}");
      await new Promise((r) => setTimeout(r, 400));
      expect(told).toBe(0);
      const changes = [() => writeFileSync(card("c1.json"), '{"a":1}'), () => rmSync(card("c2.json")), () => writeFileSync(join(root, "boîte de réception", "idee.txt"), "x")];
      for (const [i, change] of changes.entries()) {
        change();
        await vi.waitFor(() => expect(told).toBeGreaterThan(i), { timeout: 5000 });
        await new Promise((r) => setTimeout(r, 200));
        expect(told).toBe(i + 1);
      }
      folder.stop();
      writeFileSync(card("c1.json"), '{"b":22}');
      await new Promise((r) => setTimeout(r, 200));
      expect(told).toBe(3);
      rmSync(root, { recursive: true, force: true });
    });
});
