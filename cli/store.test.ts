import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardProblem } from "../src/lib/validate";
import { toISODate } from "../src/lib/utils";
import { defaultSnapshotDir, findDataDir, isRestorable, listed, normalize, Store, TodoomError } from "./store";
import { acquireLock, LockBusy, lockPath } from "./lock";

// The lock files of these tests stay in a temporary folder, not in Todoom's settings.
process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
// So is this computer's own settings file (TOD-121): never the real one.
const localFile = join(mkdtempSync(join(tmpdir(), "todoom-local-")), "settings.json");
process.env.TODOOM_LOCAL_SETTINGS = localFile;

let dir: string;
let store: Store;
const cardsDir = () => join(dir, "boards", "b1", "cards");
const onDisk = (id: string) => JSON.parse(readFileSync(join(cardsDir(), `${id}.json`), "utf8"));
const onDiskIn = (boardId: string, id: string) => JSON.parse(readFileSync(join(dir, "boards", boardId, "cards", `${id}.json`), "utf8"));

beforeEach(() => {
  rmSync(localFile, { force: true });
  dir = mkdtempSync(join(tmpdir(), "todoom-cli-"));
  mkdirSync(join(dir, "boards", "b1", "cards"), { recursive: true });
  writeFileSync(
    join(dir, "boards", "b1", "board.json"),
    JSON.stringify({
      id: "b1",
      name: "Todoom",
      columns: [
        { id: "todo", name: "À faire" },
        { id: "doing", name: "En cours" },
        { id: "check", name: "A verifier" },
      ],
      labels: [{ id: "l1", name: "Bug", color: "#f00" }],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  store = new Store(dir);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("names", () => {
  it("ignores case, accents and extra spaces", () => {
    expect(normalize("  À   FAIRE ")).toBe("a faire");
  });

  it("finds boards and columns by name or unique start", () => {
    const board = store.board("todoom");
    expect(store.column(board, "a faire").id).toBe("todo");
    expect(store.column(board, "en c").id).toBe("doing");
    expect(() => store.column(board, "a")).toThrow(/plusieurs/);
    expect(() => store.column(board, "Terminé")).toThrow(/introuvable.*À faire/);
  });
});

describe("order", () => {
  it("lists each column as the app shows it: by hand by default, priorities aside (TOD-145)", () => {
    const low = store.create("Todoom", "Basse", { priority: "P3" });
    const high = store.create("Todoom", "Haute", { priority: "P1" });
    const late = store.create("Todoom", "En retard", { priority: "P3", due: "2020-01-01" });
    const none = store.create("Todoom", "Sans priorité");
    const first = store.create("Todoom", "Arrivée d'abord", { priority: "P3", column: "A verifier" });
    const second = store.create("Todoom", "Arrivée ensuite", { priority: "P1", column: "A verifier" });
    const board = store.board("Todoom");
    expect(store.cards(board).map((c) => c.id)).toEqual([low.id, high.id, late.id, none.id, first.id, second.id]);
    // Moved on top by hand: the first one, whatever its priority.
    store.move(none.id, "À faire", "top");
    expect(store.cards(store.board("Todoom"))[0].id).toBe(none.id);
  });

  it("keeps a column sorted by priority once that is chosen, a late card first", () => {
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    raw.columns[0].sort = "priority";
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify(raw));
    const low = store.create("Todoom", "Basse", { priority: "P3" });
    const high = store.create("Todoom", "Haute", { priority: "P1" });
    const late = store.create("Todoom", "En retard", { priority: "P3", due: "2020-01-01" });
    const none = store.create("Todoom", "Sans priorité");
    expect(store.cards(store.board("Todoom")).map((c) => c.id)).toEqual([late.id, high.id, low.id, none.id]);
  });

  it("keeps a column by hand once that is chosen", () => {
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    raw.columns[0].sort = "manual";
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify(raw));
    const low = store.create("Todoom", "Basse", { priority: "P3" });
    const high = store.create("Todoom", "Haute", { priority: "P1" });
    expect(store.cards(store.board("Todoom")).map((c) => c.id)).toEqual([low.id, high.id]);
  });
});

describe("writes", () => {
  it("creates a valid card at the bottom of the first column", () => {
    const a = store.create("Todoom", "Un");
    const b = store.create("Todoom", "Deux", { labels: ["bug"], due: "2026-12-01" });
    expect(a.column).toBe("À faire");
    expect(b.order).toBeGreaterThan(a.order);
    expect(b.labels).toEqual(["Bug"]);
    expect(cardProblem(onDisk(b.id))).toBeNull();
    expect(onDisk(b.id).labels).toEqual(["l1"]);
  });

  it("moves to the bottom or the top of a column", () => {
    const a = store.create("Todoom", "Un", { column: "En cours" });
    const b = store.create("Todoom", "Deux");
    expect(store.move(b.id, "en cours").order).toBeGreaterThan(a.order);
    expect(store.move(b.id, "en cours", "top").order).toBeLessThan(a.order);
  });

  it("finds a card by the start of its id", () => {
    const a = store.create("Todoom", "Un");
    expect(store.card(a.id.slice(0, 8)).card.title).toBe("Un");
    expect(() => store.card("../../x")).toThrow(TodoomError);
  });

  it("keeps updatedAt moving forward, even past a clock in the future", () => {
    const a = store.create("Todoom", "Un");
    const future = "2099-01-01T00:00:00.000Z";
    writeFileSync(join(cardsDir(), `${a.id}.json`), JSON.stringify({ ...onDisk(a.id), updatedAt: future }));
    expect(Date.parse(store.update(a.id, { title: "Un bis" }).updatedAt)).toBeGreaterThan(Date.parse(future));
  });

  it("makes a card a routine, and stops it", () => {
    const a = store.create("Todoom", "Audit");
    expect(store.update(a.id, { repeat: "month" }).repeat).toBe("month");
    expect(onDisk(a.id).repeat).toEqual({ every: "month" });
    expect(store.update(a.id, { repeat: null }).repeat).toBeNull();
    expect(onDisk(a.id).repeat).toBeNull();
    expect(() => store.update(a.id, { repeat: "yearly" })).toThrow(/Répétition inconnue/);
  });

  it("leaves a routine's next card out of the listing until its day, and brings it when moved by hand (TOD-82)", () => {
    const a = store.create("Todoom", "Audit");
    const b = store.create("Todoom", "Autre");
    writeFileSync(join(cardsDir(), `${a.id}.json`), JSON.stringify({ ...onDisk(a.id), wakeOn: "2026-12-15" }));
    const cards = store.cards(store.board("Todoom"));
    const ids = (wanted: { archived?: boolean; waiting?: boolean }, today: string) => cards.filter((c) => listed(c, wanted, today)).map((c) => c.id);
    expect(ids({}, "2026-11-26")).toEqual([b.id]);
    expect(ids({ waiting: true }, "2026-11-26")).toEqual([a.id]);
    expect(ids({}, "2026-12-15").sort()).toEqual([a.id, b.id].sort());
    expect(store.card(a.id).card.wakeOn).toBe("2026-12-15");
    expect(store.view(store.card(a.id).card, store.board("Todoom")).wakeOn).toBe("2026-12-15");
    const moved = store.move(a.id, "À faire");
    expect(moved.wakeOn).toBeUndefined();
    expect(onDisk(a.id).wakeOn).toBeNull();
  });

  it("updates only the fields given", () => {
    const a = store.create("Todoom", "Un", { description: "Début", labels: ["Bug"], due: "2026-12-01" });
    const u = store.update(a.id, { removeLabels: ["bug"], due: null });
    expect(u).toMatchObject({ title: "Un", description: "Début", labels: [], due: null });
  });

  it("comments in files of their own and records the history, signed", () => {
    const agent = new Store(dir, { tool: "cli", author: { host: "PC-TEST", agent: "Claude" } });
    const a = agent.create("Todoom", "Un", { description: "Début" });
    const c = agent.comment(a.id, "  Fait.  ");
    expect(c).toMatchObject({ cardId: a.id, text: "Fait.", author: { host: "PC-TEST", agent: "Claude" } });
    expect(readdirSync(join(dir, "boards", "b1", "comments", a.id))).toEqual([`${c.id}.json`]);
    agent.move(a.id, "en cours");
    agent.update(a.id, { title: "Un bis" });
    const shown = agent.detail(agent.card(a.id).card, agent.board("Todoom"));
    expect(shown.description).toBe("Début");
    expect(shown.comments.map((x) => x.text)).toEqual(["Fait."]);
    expect(shown.history.map((e) => [e.field, e.from ?? null, e.to ?? null])).toEqual([
      ["created", null, "À faire"],
      ["column", "À faire", "En cours"],
      ["title", "Un", "Un bis"],
    ]);
    expect(readdirSync(join(dir, "boards", "b1", "history", a.id))).toEqual(["PC-TEST-cli.json"]);
    expect(() => agent.comment(a.id, "   ")).toThrow(/vide/);
  });

  it("sets and clears a priority by name, default levels included", () => {
    const a = store.create("Todoom", "Un", { priority: "p2" });
    expect(a.priority).toBe("P2");
    expect(onDisk(a.id).priority).toBe("p2");
    expect(store.update(a.id, { priority: null }).priority).toBeNull();
    expect(() => store.update(a.id, { priority: "P9" })).toThrow(/Priorité.*P1/);
  });

  it("caps its history file as the app does: the latest events, the creation kept (TOD-92)", () => {
    const writer = new Store(dir, { tool: "cli", author: { host: "PC-TEST" } });
    const a = writer.create("Todoom", "Un");
    const path = join(dir, "boards", "b1", "history", a.id, "PC-TEST-cli.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    const by = file.events[0].by;
    const many = Array.from({ length: 1200 }, (_, i) => ({ at: `2026-11-01T00:00:00.${String(i).padStart(3, "0")}Z`, by, field: "title", from: null, to: String(i) }));
    writeFileSync(path, JSON.stringify({ ...file, events: [{ at: "2026-10-01T00:00:00.000Z", by, field: "created", to: "À faire" }, ...many] }));
    writer.update(a.id, { title: "Deux" });
    const events = JSON.parse(readFileSync(path, "utf8")).events;
    expect(events).toHaveLength(1000);
    expect(events[0].field).toBe("created");
    expect(events.at(-1)).toMatchObject({ field: "title", to: "Deux" });
  });

  it("reads a due date written wrong as none, and keeps a link of an unknown type (TOD-94)", () => {
    const a = store.create("Todoom", "Un");
    writeFileSync(join(cardsDir(), `${a.id}.json`), JSON.stringify({ ...onDisk(a.id), due: "31/12/2026", links: [{ type: "supersedes", cardId: "x" }] }));
    expect(store.detail(store.card(a.id).card, store.board("Todoom"))).toMatchObject({ due: null });
    store.update(a.id, { title: "Un bis" });
    expect(onDisk(a.id)).toMatchObject({ title: "Un bis", due: null, links: [{ type: "supersedes", cardId: "x" }] });
    expect(cardProblem(onDisk(a.id))).toBeNull();
  });

  it("reads the folder once where it used to read it twice or once per link (TOD-95)", () => {
    const a = store.create("Todoom", "Un");
    const others = [store.create("Todoom", "Deux"), store.create("Todoom", "Trois"), store.create("Todoom", "Quatre")];
    for (const o of others) store.link(a.id, "relates-to", o.id);
    const boards = vi.spyOn(store, "boards");
    const shown = store.detail(store.card(a.id).card, store.board("Todoom"));
    expect(shown.links.map((l) => ("ref" in l ? l.ref : null))).toEqual(["TOD-2", "TOD-3", "TOD-4"]);
    // card() and board() above read them once each; detail() once for its three links.
    expect(boards).toHaveBeenCalledTimes(3);
    boards.mockRestore();

    const cards = vi.spyOn(store as unknown as { cards: (b: unknown) => unknown[] }, "cards");
    expect(store.create("Todoom", "Cinq", { column: "À faire" })).toMatchObject({ ref: "TOD-5" });
    expect(cards).toHaveBeenCalledTimes(1);
    cards.mockRestore();
  });

  it("links two cards on both sides, across boards, and unlinks both", () => {
    mkdirSync(join(dir, "boards", "b2", "cards"), { recursive: true });
    writeFileSync(
      join(dir, "boards", "b2", "board.json"),
      JSON.stringify({ id: "b2", name: "Nyx", columns: [{ id: "n0", name: "À faire" }, { id: "n1", name: "Terminé" }], labels: [] }),
    );
    const a = store.create("Todoom", "Un");
    const b = store.create("Nyx", "Autre");
    const linked = store.link(a.id, "depends-on", b.id);
    expect(linked.links).toEqual([{ type: "dependsOn", cardId: b.id, ref: "NYX-1", title: "Autre", board: "Nyx", column: "À faire", finished: false, unblocked: false }]);
    expect(store.card(b.id).card.links).toEqual([{ type: "blocks", cardId: a.id }]);
    store.move(b.id, "terminé");
    expect(store.detail(store.card(a.id).card, store.board("Todoom")).links[0]).toMatchObject({ finished: true });
    expect(store.unlink(a.id, b.id).links).toEqual([]);
    expect(store.card(b.id).card.links).toEqual([]);
    expect(() => store.link(a.id, "depends-on", a.id)).toThrow(/elle-même/);
    expect(() => store.link(a.id, "parent", b.id)).toThrow(/Type de lien/);
  });

  it("gives the board a key and each new card the next number, found by its short id", () => {
    const a = store.create("Todoom", "Un");
    const b = store.create("Todoom", "Deux");
    expect([a.ref, b.ref]).toEqual(["TOD-1", "TOD-2"]);
    expect(JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8")).key).toBe("TOD");
    store.archive(b.id);
    expect(store.create("Todoom", "Trois").ref).toBe("TOD-3");
    expect(store.card("tod-2").card.title).toBe("Deux");
    expect(() => store.card("TOD-99")).toThrow(/introuvable/);
  });

  it("suggests the branch from the board's format until one is set, and can record it", () => {
    const a = store.create("Todoom", "Thème clair", { labels: ["bug"] });
    expect(a.suggestedBranch).toBe("fix/TOD-1-theme-clair");
    expect(store.branch(a.id)).toBe("fix/TOD-1-theme-clair");
    expect(onDisk(a.id).branch).toBeNull();
    expect(store.branch(a.id, { save: true })).toBe("fix/TOD-1-theme-clair");
    expect(onDisk(a.id).branch).toBe("fix/TOD-1-theme-clair");
    const shown = store.detail(store.card(a.id).card, store.board("Todoom"));
    expect(shown).toMatchObject({ branch: "fix/TOD-1-theme-clair" });
    expect("suggestedBranch" in shown).toBe(false);
    // A branch named otherwise is kept.
    store.update(a.id, { branch: "hotfix/theme" });
    expect(store.branch(a.id, { save: true })).toBe("hotfix/theme");
  });

  it("gives the suggested name when the card's own can't go on a command line, and refuses to record one (TOD-233)", () => {
    const a = store.create("Todoom", "Thème clair");
    for (const bad of ["x --discard-changes", "--discard-changes", "a..b", "a;b"]) {
      writeFileSync(join(cardsDir(), `${a.id}.json`), JSON.stringify({ ...onDisk(a.id), branch: bad }));
      expect(store.branch(a.id), bad).toBe("feat/TOD-1-theme-clair");
      expect(() => store.update(a.id, { branch: bad }), bad).toThrow(/Nom de branche refusé/);
    }
    // Emptied, it is removed as before.
    expect(store.update(a.id, { branch: "  " }).branch).toBeNull();
  });

  it("sets the branch and the merge request, which keeps its state when its address changes", () => {
    const a = store.create("Todoom", "Un");
    const url = "https://gitlab.com/g/p/-/merge_requests/4";
    expect(store.update(a.id, { branch: " feature/x ", mrUrl: url })).toMatchObject({ branch: "feature/x", mergeRequest: { url, state: "open" } });
    expect(store.update(a.id, { mrState: "merged" }).mergeRequest).toEqual({ url, state: "merged" });
    expect(store.update(a.id, { mrUrl: url + "0" }).mergeRequest?.state).toBe("merged");
    expect(() => store.update(a.id, { mrUrl: "javascript:alert(1)" })).toThrow(/invalide/);
    expect(() => store.update(a.id, { mrState: "done" })).toThrow(/inconnu/);
    expect(store.update(a.id, { branch: null, mrUrl: null })).toMatchObject({ branch: null, mergeRequest: null });
    const b = store.create("Todoom", "Deux");
    expect(() => store.update(b.id, { mrState: "merged" })).toThrow(/adresse/);
  });

  it("takes a card as a lock, moves it on the way, and releases it", () => {
    const claude = new Store(dir, { tool: "mcp", author: { host: "PC-Main", agent: "Claude" } });
    const other = new Store(dir, { tool: "cli", author: { host: "PC-Portable" } });
    const a = claude.create("Todoom", "Un");
    const taken = claude.claim(a.id, { column: "en cours", conversation: "login" });
    expect(taken).toMatchObject({ column: "En cours", claimedBy: { host: "PC-Main", agent: "Claude", conversation: "login" } });
    expect(() => other.claim(a.id)).toThrow("déjà pris par PC-Main · Claude (login)");
    expect(() => claude.claim(a.id, { conversation: "export" })).toThrow(/déjà pris/);
    expect(() => other.release(a.id)).toThrow(/pas par toi/);
    expect(claude.claim(a.id, { conversation: "login" }).claimedBy?.conversation).toBe("login");
    expect(claude.release(a.id, { conversation: "login" }).claimedBy).toBeNull();
    expect(other.claim(a.id).claimedBy?.host).toBe("PC-Portable");
    expect(claude.claim(a.id, { force: true }).claimedBy?.agent).toBe("Claude");
    const history = claude.history(claude.board("Todoom"), a.id).filter((e) => e.field === "claimedBy");
    expect(history.map((e) => e.to ?? null)).toEqual(["PC-Main · Claude (login)", null, "PC-Portable", "PC-Main · Claude"]);
  });

  it("reads and writes the board's context, keeping its other fields", () => {
    expect(store.boardDetail("todoom")).toMatchObject({ name: "Todoom", description: "", columns: ["À faire", "En cours", "A verifier"] });
    const done = store.setBoardDescription("todoom", "## Dépôt\nC:/projets/todoom\n\n");
    expect(done.description).toBe("## Dépôt\nC:/projets/todoom");
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    expect(raw.labels).toEqual([{ id: "l1", name: "Bug", color: "#f00" }]);
    expect(raw.description).toBe("## Dépôt\nC:/projets/todoom");
  });

  it("moves a card to another board with its comments, labels matched by name, a new number", () => {
    mkdirSync(join(dir, "boards", "b2", "cards"), { recursive: true });
    writeFileSync(
      join(dir, "boards", "b2", "board.json"),
      JSON.stringify({ id: "b2", name: "Nyx", key: "NYX", columns: [{ id: "n0", name: "Backlog" }, { id: "n1", name: "En cours" }], labels: [{ id: "nb", name: "bug", color: "#f00" }] }),
    );
    const a = store.create("Todoom", "Un", { labels: ["Bug"] });
    store.comment(a.id, "Avant le déplacement");
    const moved = store.moveToBoard(a.id, "nyx", "en cours");
    expect(moved).toMatchObject({ id: a.id, board: "Nyx", column: "En cours", labels: ["bug"], ref: "NYX-1" });
    expect(existsSync(join(dir, "boards", "b1", "cards", `${a.id}.json`))).toBe(false);
    expect(existsSync(join(dir, "boards", "b1", "comments", a.id))).toBe(false);
    const shown = store.detail(store.card(a.id).card, store.board("Nyx"));
    expect(shown.comments.map((c) => c.text)).toEqual(["Avant le déplacement"]);
    expect(shown.history.at(-1)).toMatchObject({ field: "board", from: "Todoom / À faire", to: "Nyx / En cours" });
  });

  it("archives and restores at the bottom of the column", () => {
    const a = store.create("Todoom", "Un");
    const b = store.create("Todoom", "Deux");
    expect(store.archive(a.id).archived).toBe(true);
    const r = store.restore(a.id);
    expect(r.archived).toBe(false);
    expect(r.order).toBeGreaterThan(b.order);
  });

  it("refuses bad input without writing anything", () => {
    const a = store.create("Todoom", "Un");
    const before = readFileSync(join(cardsDir(), `${a.id}.json`), "utf8");
    expect(() => store.update(a.id, { due: "demain" })).toThrow(/Échéance/);
    expect(() => store.update(a.id, { title: "  " })).toThrow(/titre/);
    expect(() => store.update(a.id, { addLabels: ["Nope"] })).toThrow(/Étiquette/);
    expect(readFileSync(join(cardsDir(), `${a.id}.json`), "utf8")).toBe(before);
    expect(readdirSync(cardsDir()).filter((f) => f.includes("tmp"))).toEqual([]);
  });

  it("skips broken card files instead of failing", () => {
    store.create("Todoom", "Un");
    writeFileSync(join(cardsDir(), "broken.json"), "{ not json");
    writeFileSync(join(cardsDir(), "wrong.json"), JSON.stringify({ id: "wrong", title: 42 }));
    expect(store.cards(store.board("Todoom")).map((c) => c.title)).toEqual(["Un"]);
  });
});

describe("files written by someone else in the synced folder", () => {
  it("never follows a card or board id out of the data folder", () => {
    const outside = `${dir}-outside`;
    mkdirSync(outside, { recursive: true });
    try {
      // From boards/b1/cards: four levels up is the data folder's parent.
      const sneaky = `../../../../${basename(outside)}/pwned`;
      writeFileSync(join(cardsDir(), "x.json"), JSON.stringify({ id: sneaky, number: 7, columnId: "todo", title: "t", updatedAt: "1" }));
      // An id that differs from its file name is skipped, whatever it holds.
      writeFileSync(join(cardsDir(), "other.json"), JSON.stringify({ id: "c2", number: 8, columnId: "todo", title: "t", updatedAt: "1" }));
      expect(store.cards(store.board("Todoom"))).toEqual([]);
      expect(() => store.card(`${store.board("Todoom").key ?? "TOD"}-7`)).toThrow(TodoomError);
      expect(() => store.card("other")).toThrow(TodoomError);
      expect(readdirSync(outside)).toEqual([]);
      // A board whose content id isn't its folder name is skipped too.
      mkdirSync(join(dir, "boards", "b2"));
      writeFileSync(join(dir, "boards", "b2", "board.json"), JSON.stringify({ id: "../b1", name: "Piège", columns: [], updatedAt: "1" }));
      expect(store.boards().map((b) => b.id)).toEqual(["b1"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("who works on a board (TOD-208)", () => {
  it("is the user's line, kept on the board, cleared by null or an empty text", () => {
    expect(store.boardDetail("Todoom").workingOn).toBeNull();
    store.updateBoard("Todoom", { workingOn: "  PC-Main   +\n Claude " });
    const file = () => JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    expect(file().workingOn).toBe("PC-Main + Claude");
    expect(store.boardDetail("Todoom").workingOn).toBe("PC-Main + Claude");
    expect(() => store.updateBoard("Todoom", { workingOn: "x".repeat(201) })).toThrow(/200 caractères/);
    store.updateBoard("Todoom", { workingOn: " " });
    expect(file().workingOn).toBeUndefined();
    store.updateBoard("Todoom", { workingOn: "PC-Portable" });
    store.updateBoard("Todoom", { workingOn: null });
    expect("workingOn" in file()).toBe(false);
  });
});

describe("a new board", () => {
  it("is made like in the app: template, key, last in the sidebar, context and repository", () => {
    const made = store.createBoard("Ongaku", { repo: "https://github.com/me/ongaku", description: "## Dépôt\nongaku" });
    expect(made).toMatchObject({ name: "Ongaku", key: "ONG", repo: "https://github.com/me/ongaku", description: "## Dépôt\nongaku" });
    expect(made.columns).toEqual(["À faire", "En cours", "A verifier", "Terminé", "Backlog"]);
    expect(made.labels).toContain("Bug");
    expect(made.labels).toContain("Audit");
    expect(readdirSync(join(dir, "boards", made.id))).toEqual(["board.json", "cards"]);
    // Its cards get the key at once.
    expect(store.create("Ongaku", "Premier ticket").ref).toBe("ONG-1");
  });

  it("copies the set-up of a board, or takes the simple one", () => {
    expect(store.createBoard("Copie", { template: "todoom" }).columns).toEqual(["À faire", "En cours", "A verifier"]);
    expect(store.createBoard("Courses", { template: "simple" }).columns).toEqual(["À faire", "En cours", "Terminé"]);
    // Done is folded in a simple board, as in the app; a copy keeps the folding of its model.
    expect(store.columns("Courses").columns.map((c) => [c.name, c.collapsed])).toEqual([
      ["À faire", false],
      ["En cours", false],
      ["Terminé", true],
    ]);
    expect(store.columns("Copie").columns.every((c) => !c.collapsed)).toBe(true);
  });

  it("follows the template chosen in the settings when none is given (TOD-204)", () => {
    store.setSettings({ boardTemplate: "simple" }, { shared: true });
    expect(store.createBoard("Courses").columns).toEqual(["À faire", "En cours", "Terminé"]);
    // This computer's choice goes before the shared one: a copy of a board.
    store.setSettings({ boardTemplate: "Todoom" });
    expect(store.createBoard("Test Claude").columns).toEqual(["À faire", "En cours", "A verifier"]);
    expect(store.createBoard("Dev", { template: "dev" }).columns).toEqual(["À faire", "En cours", "A verifier", "Terminé", "Backlog"]);
    // The board copied is in the trash: back to « dev ».
    store.trashBoard("Todoom");
    expect(store.createBoard("Sans modèle").columns).toEqual(["À faire", "En cours", "A verifier", "Terminé", "Backlog"]);
  });

  it("refuses an existing name, an empty one, or an address that isn't a repository", () => {
    expect(() => store.createBoard(" todoom ")).toThrow(/existe déjà/);
    expect(() => store.createBoard("  ")).toThrow(TodoomError);
    expect(() => store.createBoard("X", { repo: "file:///etc" })).toThrow(/dépôt/);
    expect(store.boards().map((b) => b.name)).toEqual(["Todoom"]);
  });
});

describe("two writers on the same computer", () => {
  // The app writes without this lock: what it writes between our reading and our writing is kept.
  const appWrites = (id: string, patch: Record<string, unknown>) => {
    const file = join(cardsDir(), `${id}.json`);
    const card = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...card, ...patch, updatedAt: new Date(Date.parse(card.updatedAt) + 1000).toISOString() }));
  };
  const someoneElse = (conversation: string) => ({ host: "PC-Main", agent: "Claude", conversation, at: "2026-11-23T10:00:00.000Z" });

  it("a card changed underneath is written again from the fresh version", () => {
    const a = store.create("Todoom", "Carte");
    let once = true;
    // Between the reading and the writing of the update, the card is taken elsewhere.
    store.beforeWrite = () => {
      if (!once) return;
      once = false;
      appWrites(a.id, { claimedBy: someoneElse("autre") });
    };
    const updated = store.update(a.id, { title: "Carte renommée" });
    expect(updated.title).toBe("Carte renommée");
    // The other one's claim was not lost.
    expect(onDisk(a.id).claimedBy?.conversation).toBe("autre");
  });

  it("a claim made underneath wins: the second one is refused", () => {
    const a = store.create("Todoom", "Carte");
    let once = true;
    store.beforeWrite = () => {
      if (!once) return;
      once = false;
      appWrites(a.id, { claimedBy: someoneElse("première") });
    };
    expect(() => store.claim(a.id, { conversation: "seconde" })).toThrow(/déjà pris/);
    expect(onDisk(a.id).claimedBy.conversation).toBe("première");
  });

  it("waits for the lock, takes over one left by a dead process", () => {
    const lockDir = mkdtempSync(join(tmpdir(), "todoom-lock-"));
    const release = acquireLock(dir, { dir: lockDir });
    // Held by this live process: another taker waits, then gives up.
    expect(() => acquireLock(dir, { dir: lockDir, waitMs: 50 })).toThrow(LockBusy);
    release();
    acquireLock(dir, { dir: lockDir })();
    // Left by a process that no longer exists, a while ago: taken over at once.
    const abandoned = lockPath(dir, lockDir);
    writeFileSync(abandoned, JSON.stringify({ pid: 999999, at: "2026-01-01T00:00:00Z" }));
    const old = new Date(Date.now() - 5000);
    utimesSync(abandoned, old, old);
    acquireLock(dir, { dir: lockDir, waitMs: 50 })();
    // Just written by a process gone at once: not judged abandoned yet (Windows may still show a lock just given back).
    writeFileSync(abandoned, JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
    expect(() => acquireLock(dir, { dir: lockDir, waitMs: 50 })).toThrow(LockBusy);
    rmSync(lockDir, { recursive: true, force: true });
  });

  it("names one lock per folder, however its path is written (TOD-230)", () => {
    const lockDir = mkdtempSync(join(tmpdir(), "todoom-lock-"));
    const spellings = [dir, `${dir}/`, `${dir}${sep}`, dir.replaceAll(sep, "/"), join(dir, "boards", ".."), relative(process.cwd(), dir), dir.toUpperCase()];
    expect(new Set(spellings.map((d) => lockPath(d, lockDir))).size).toBe(1);
    rmSync(lockDir, { recursive: true, force: true });
  });

  it("puts the project sheet, the card templates and the categories under the lock too (TOD-230)", () => {
    const lockDir = mkdtempSync(join(tmpdir(), "todoom-lock-"));
    const waiting = new Store(dir, undefined, { dir: lockDir, waitMs: 50 });
    waiting.saveCardTemplate("Modèle");
    waiting.createCategory("En cours");
    // Held under another spelling of the same folder: every write waits, then gives up.
    const release = acquireLock(`${dir}${sep}`, { dir: lockDir });
    try {
      expect(() => waiting.updateBoardInfo("todoom", "tech", { languages: ["TypeScript"] })).toThrow(LockBusy);
      expect(() => waiting.saveCardTemplate("Autre")).toThrow(LockBusy);
      expect(() => waiting.deleteCardTemplate("Modèle")).toThrow(LockBusy);
      expect(() => waiting.createCategory("En pause")).toThrow(LockBusy);
      expect(() => waiting.updateCategory("En cours", { name: "Actif" })).toThrow(LockBusy);
      expect(() => waiting.deleteCategory("En cours")).toThrow(LockBusy);
    } finally {
      release();
    }
    // Two writers of the same sheet, one after the other: both sections are kept.
    new Store(dir, undefined, { dir: lockDir }).updateBoardInfo("todoom", "tech", { languages: ["TypeScript"] });
    const sheet = new Store(dir, undefined, { dir: lockDir }).updateBoardInfo("todoom", "ci", { provider: "GitHub Actions" });
    expect(sheet.filled).toEqual(expect.arrayContaining(["tech", "ci"]));
    rmSync(lockDir, { recursive: true, force: true });
  });

});

describe("sizes", () => {
  it("refuses a field longer than the app allows, with a clear message, and writes nothing", () => {
    const a = store.create("Todoom", "Carte");
    const before = readFileSync(join(cardsDir(), `${a.id}.json`), "utf8");
    expect(() => store.update(a.id, { description: "x".repeat(100_001) })).toThrow(/« description » est trop long/);
    expect(() => store.create("Todoom", "t".repeat(501))).toThrow(/« title » est trop long/);
    expect(readFileSync(join(cardsDir(), `${a.id}.json`), "utf8")).toBe(before);
  });

  it("skips a card file over 5 MB without reading it, as the app does", () => {
    store.create("Todoom", "Normale");
    const huge = join(cardsDir(), "huge.json");
    writeFileSync(huge, "");
    truncateSync(huge, 5 * 1024 * 1024 + 1);
    expect(store.cards(store.board("Todoom")).map((c) => c.title)).toEqual(["Normale"]);
  });
});

describe("data folder", () => {
  it("takes TODOOM_DIR and refuses a folder without boards", () => {
    const saved = process.env.TODOOM_DIR;
    process.env.TODOOM_DIR = dir;
    try {
      expect(findDataDir()).toBe(dir);
      expect(() => findDataDir(tmpdir())).toThrow(/boards/);
    } finally {
      if (saved === undefined) delete process.env.TODOOM_DIR;
      else process.env.TODOOM_DIR = saved;
    }
  });
});

describe("what an agent needs to work without going around the tool (TOD-70)", () => {
  const addBoard = (id: string, name: string, columns: { id: string; name: string }[]) => {
    mkdirSync(join(dir, "boards", id, "cards"), { recursive: true });
    writeFileSync(join(dir, "boards", id, "board.json"), JSON.stringify({ id, name, columns, labels: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }));
  };

  it("changes a checklist: adds, ticks, unticks and removes items by position, id or start of text", () => {
    const a = store.create("Todoom", "Un");
    let c = store.checklist(a.id, { add: ["Écrire les tests", "Mettre à jour la doc", "  ", "Publier"] });
    expect(c.checklist.map((i) => [i.text, i.done])).toEqual([["Écrire les tests", false], ["Mettre à jour la doc", false], ["Publier", false]]);
    c = store.checklist(a.id, { check: ["1", "ecrire"], remove: ["publier"] });
    expect(c.checklist.map((i) => [i.text, i.done])).toEqual([["Écrire les tests", true], ["Mettre à jour la doc", false]]);
    // Positions mean the checklist as it was: item 2 is still « Mettre à jour la doc » even with item 1 removed in the same call.
    c = store.checklist(a.id, { remove: ["1"], check: ["2"] });
    expect(c.checklist.map((i) => [i.text, i.done])).toEqual([["Mettre à jour la doc", true]]);
    c = store.checklist(a.id, { uncheck: [c.checklist[0].id] });
    expect(c.checklist[0].done).toBe(false);
    expect(() => store.checklist(a.id, { check: ["9"] })).toThrow(/Pas d'élément « 9 »/);
    expect(() => store.checklist(a.id, {})).toThrow(/Rien à changer/);
    expect(cardProblem(onDisk(a.id))).toBeNull();
  });

  it("searches every board, not the trashed ones, and the archived ones on demand", () => {
    addBoard("b2", "Solaris", [{ id: "s1", name: "À faire" }]);
    addBoard("b3", "Vieux", [{ id: "v1", name: "À faire" }]);
    store.create("Todoom", "Export PDF", { description: "x" });
    store.create("Solaris", "Rapport", { description: "Un export en PDF aussi" });
    store.create("Vieux", "Export perdu");
    // « Vieux » goes to the trash.
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b3", "board.json"), "utf8"));
    writeFileSync(join(dir, "boards", "b3", "board.json"), JSON.stringify({ ...raw, archivedAt: "2026-01-02T00:00:00.000Z" }));
    const archived = store.create("Todoom", "Ancien export");
    store.archive(archived.id);
    expect(store.search("EXPORT").map((c) => [c.board, c.title])).toEqual([["Solaris", "Rapport"], ["Todoom", "Export PDF"]]);
    expect(store.search("export", { archived: true }).map((c) => c.title)).toEqual(["Ancien export"]);
    expect(() => store.search("  ")).toThrow(/vide/);
  });

  it("lists the cards taken here, on every board, or only this conversation's", () => {
    addBoard("b2", "Solaris", [{ id: "s1", name: "À faire" }]);
    const here = new Store(dir, { tool: "mcp", author: { host: "PC-Main", agent: "Claude" } });
    const there = new Store(dir, { tool: "cli", author: { host: "PC-Portable" } });
    const a = here.create("Todoom", "Un");
    const b = here.create("Solaris", "Deux");
    const c = here.create("Todoom", "Trois");
    here.claim(a.id, { conversation: "login" });
    here.claim(b.id, { conversation: "export" });
    there.claim(c.id);
    expect(here.mine().map((x) => x.title)).toEqual(["Deux", "Un"]);
    expect(here.mine({ conversation: "login" }).map((x) => x.title)).toEqual(["Un"]);
    expect(there.mine().map((x) => x.title)).toEqual(["Trois"]);
  });

  it("gives the card to take: first of « À faire » as shown, not taken, not waiting on an unfinished one", () => {
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    raw.columns.push({ id: "done", name: "Terminé" });
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify(raw));
    const low = store.create("Todoom", "Basse", { priority: "P3" });
    const high = store.create("Todoom", "Haute", { priority: "P1" });
    const blocker = store.create("Todoom", "Prérequis", { column: "En cours" });
    // The top card as the user ranged it, not the highest priority (TOD-145).
    expect(store.next("Todoom")?.title).toBe("Basse");
    store.move(high.id, "À faire", "top");
    expect(store.next("Todoom")?.title).toBe("Haute");
    store.claim(high.id);
    expect(store.next("Todoom")?.title).toBe("Basse");
    store.link(low.id, "depends-on", blocker.id);
    expect(store.next("Todoom")).toBeNull();
    store.move(blocker.id, "Terminé");
    expect(store.next("Todoom")).toMatchObject({ title: "Basse", links: [{ type: "dependsOn", finished: true }] });
    expect(store.next("Todoom", { column: "en cours" })).toBeNull();
  });

  it("takes a card whose dependency waits for review, on a board set so (TOD-102)", () => {
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    const file = join(dir, "boards", "b1", "board.json");
    const first = store.create("Todoom", "Prérequis", { column: "A verifier" });
    const next = store.create("Todoom", "Suite");
    store.link(next.id, "depends-on", first.id);
    expect(store.next("Todoom")).toBeNull();
    writeFileSync(file, JSON.stringify({ ...raw, dependencyDoneAt: "review" }));
    expect(store.next("Todoom")).toMatchObject({ title: "Suite", links: [{ type: "dependsOn", finished: false, unblocked: true }] });
  });

  it("puts a card just before or after another one, in that one's column", () => {
    const raw = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    raw.columns[0].sort = "manual";
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify(raw));
    const a = store.create("Todoom", "A");
    const b = store.create("Todoom", "B");
    const c = store.create("Todoom", "C");
    const d = store.create("Todoom", "D", { column: "En cours" });
    const order = () => store.cards(store.board("Todoom")).filter((x) => x.columnId === "todo").map((x) => x.title);
    store.place(c.id, "before", b.id);
    expect(order()).toEqual(["A", "C", "B"]);
    store.place(a.id, "after", b.id);
    expect(order()).toEqual(["C", "B", "A"]);
    expect(store.place(d.id, "before", c.id).column).toBe("À faire");
    expect(order()).toEqual(["D", "C", "B", "A"]);
    expect(() => store.place(a.id, "after", a.id)).toThrow(/elle-même/);
  });
});

describe("a link that would close a cycle (TOD-73)", () => {
  it("is refused, with the cards named, and nothing is written", () => {
    const a = store.create("Todoom", "A");
    const b = store.create("Todoom", "B");
    const c = store.create("Todoom", "C");
    store.link(a.id, "depends-on", b.id);
    store.link(b.id, "depends-on", c.id);
    expect(() => store.link(c.id, "depends-on", a.id)).toThrow(/Lien refusé : TOD-\d+ dépend déjà/);
    expect(() => store.link(a.id, "blocks", c.id)).toThrow(new RegExp(`Lien refusé : ${a.ref} dépend déjà`));
    expect(onDisk(c.id).links).toEqual([{ type: "blocks", cardId: b.id }]);
    // Another kind of link between them is fine.
    expect(store.link(c.id, "relates-to", a.id).links).toContainEqual(expect.objectContaining({ type: "relatesTo" }));
  });
});

describe("links under the data folder (TOD-85)", () => {
  // A folder link: a junction on Windows (no rights needed), a symbolic link elsewhere.
  const linkDir = (target: string, link: string) => symlinkSync(target, link, "junction");
  let outside: string;
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), "todoom-outside-"));
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  it("reads nothing, writes nothing through a linked folder of cards", () => {
    const kept = store.create("Todoom", "Gardée");
    writeFileSync(join(outside, "secret.json"), JSON.stringify({ ...onDisk(kept.id), id: "secret", title: "Dehors" }));
    rmSync(cardsDir(), { recursive: true });
    linkDir(outside, cardsDir());
    expect(store.cards(store.board("Todoom"))).toEqual([]);
    expect(() => store.create("Todoom", "Nouvelle")).toThrow(/passe par un lien/);
    expect(readdirSync(outside)).toEqual(["secret.json"]);
  });

  it("refuses a comment whose folder is a link, and leaves its target alone", () => {
    const card = store.create("Todoom", "Carte");
    mkdirSync(join(dir, "boards", "b1", "comments"), { recursive: true });
    linkDir(outside, join(dir, "boards", "b1", "comments", card.id));
    expect(() => store.comment(card.id, "Bonjour")).toThrow(/comments\/.* passe par un lien/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("never writes through a temporary file left as a link", () => {
    const card = store.create("Todoom", "Carte");
    linkDir(outside, join(cardsDir(), `${card.id}.json.${process.pid}.tmp`));
    store.update(card.id, { title: "Renommée" });
    expect(onDisk(card.id).title).toBe("Renommée");
    expect(readdirSync(outside)).toEqual([]);
  });

  it.each(["comments", "history", "attachments"])("brings no file from outside when %s of a card filed away is a link (TOD-184)", (linked) => {
    const card = store.create("Todoom", "Rangée");
    store.archive(card.id);
    const cold = join(dir, "boards", "b1", "archive", card.id);
    mkdirSync(cold, { recursive: true });
    renameSync(join(cardsDir(), `${card.id}.json`), join(cold, "card.json"));
    for (const kind of ["comments", "history", "attachments"]) {
      rmSync(join(dir, "boards", "b1", kind, card.id), { recursive: true, force: true });
      if (kind !== linked) {
        mkdirSync(join(cold, kind));
        writeFileSync(join(cold, kind, "reste.json"), "{}");
      }
    }
    writeFileSync(join(outside, "secret.json"), "dehors");
    linkDir(outside, join(cold, linked));
    const before = readdirSync(cold).sort();

    expect(() => store.restore(card.id)).toThrow(new RegExp(`${linked} passe par un lien`));

    expect(readFileSync(join(outside, "secret.json"), "utf8")).toBe("dehors");
    expect(readdirSync(cold).sort()).toEqual(before);
    for (const kind of before.filter((k) => k !== "card.json" && k !== linked)) expect(readdirSync(join(cold, kind))).toEqual(["reste.json"]);
    expect(existsSync(join(cardsDir(), `${card.id}.json`))).toBe(false);
    // Deleting it for good leaves the target alone too.
    store.deleteCard(card.id);
    expect(existsSync(cold)).toBe(false);
    expect(readdirSync(outside)).toEqual(["secret.json"]);
  });

  it("does not list a board that is a link", () => {
    const other = mkdtempSync(join(tmpdir(), "todoom-board-"));
    writeFileSync(join(other, "board.json"), readFileSync(join(dir, "boards", "b1", "board.json"), "utf8").replace(/"b1"/, '"b2"').replace("Todoom", "Dehors"));
    linkDir(other, join(dir, "boards", "b2"));
    expect(store.boards().map((b) => b.name)).toEqual(["Todoom"]);
    rmSync(join(dir, "boards", "b2"));
    rmSync(other, { recursive: true, force: true });
  });
});

describe("never undoing what's on disk (TOD-89)", () => {
  const historyFile = (id: string) => {
    const folder = join(dir, "boards", "b1", "history", id);
    return join(folder, readdirSync(folder)[0]);
  };
  const nyx = () => {
    mkdirSync(join(dir, "boards", "b2", "cards"), { recursive: true });
    writeFileSync(join(dir, "boards", "b2", "board.json"), JSON.stringify({ id: "b2", name: "Nyx", key: "NYX", columns: [{ id: "n0", name: "Backlog" }], labels: [] }));
  };

  it("never writes over a history file it can't read: cut by Drive, or not a history", () => {
    const a = store.create("Todoom", "Carte");
    const file = historyFile(a.id);
    for (const broken of ['{"cardId": "coupé par Dri', '{"something": "else"}']) {
      writeFileSync(file, broken);
      expect(() => store.update(a.id, { title: `Renommée ${broken.length}` })).toThrow(/historique .*illisible : il n'est pas écrasé/);
      expect(readFileSync(file, "utf8")).toBe(broken);
      // Nothing is changed (TOD-156): the history is read first.
      expect(onDisk(a.id).title).toBe("Carte");
    }
  });

  it("moves nothing to another board when its folders there are already taken", () => {
    nyx();
    const a = store.create("Todoom", "Carte");
    store.comment(a.id, "Reste ici");
    mkdirSync(join(dir, "boards", "b2", "comments", a.id), { recursive: true });
    expect(() => store.moveToBoard(a.id, "nyx")).toThrow(/déjà un dossier comments/);
    expect(onDisk(a.id).boardId).toBe("b1");
    expect(store.comments(store.board("Todoom"), a.id).map((c) => c.text)).toEqual(["Reste ici"]);
    expect(existsSync(join(dir, "boards", "b1", "history", a.id))).toBe(true);
    expect(existsSync(join(dir, "boards", "b2", "cards", `${a.id}.json`))).toBe(false);
  });

  it("moves the card as it is on disk when the app changed it meanwhile", () => {
    nyx();
    const a = store.create("Todoom", "Carte");
    let once = true;
    store.beforeWrite = () => {
      if (!once) return;
      once = false;
      const file = join(cardsDir(), `${a.id}.json`);
      const card = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...card, title: "Renommée dans l'app", updatedAt: new Date(Date.parse(card.updatedAt) + 1000).toISOString() }));
    };
    const moved = store.moveToBoard(a.id, "nyx");
    expect(moved).toMatchObject({ board: "Nyx", title: "Renommée dans l'app" });
    expect(existsSync(join(cardsDir(), `${a.id}.json`))).toBe(false);
  });

  it("takes over at once an empty lock file left by a process stopped before writing it", () => {
    const lockDir = mkdtempSync(join(tmpdir(), "todoom-lock-"));
    mkdirSync(join(lockDir, "locks"), { recursive: true });
    const empty = lockPath(dir, lockDir);
    writeFileSync(empty, "");
    const old = new Date(Date.now() - 5000);
    utimesSync(empty, old, old);
    acquireLock(dir, { dir: lockDir, waitMs: 50 })();
    // Just made (its writer may be writing it now): left alone.
    writeFileSync(empty, "");
    expect(() => acquireLock(dir, { dir: lockDir, waitMs: 50 })).toThrow(LockBusy);
    rmSync(lockDir, { recursive: true, force: true });
  });
});

describe("an MCP server limited to one board (TOD-93)", () => {
  it("sees, reads and writes that board only", () => {
    mkdirSync(join(dir, "boards", "b2", "cards"), { recursive: true });
    writeFileSync(join(dir, "boards", "b2", "board.json"), JSON.stringify({ id: "b2", name: "Nyx", key: "NYX", columns: [{ id: "n0", name: "À faire" }], labels: [] }));
    const other = store.create("Nyx", "Secret de Nyx");
    const mine = store.create("Todoom", "Carte de Todoom");
    const limited = new Store(dir);
    limited.restrictTo("todoom");
    expect(limited.boards().map((b) => b.name)).toEqual(["Todoom"]);
    expect(() => limited.board("Nyx")).toThrow(/introuvable/);
    expect(() => limited.card(other.id)).toThrow();
    expect(() => limited.card(other.ref!)).toThrow();
    expect(() => limited.comment(other.id, "x")).toThrow();
    expect(() => limited.moveToBoard(mine.id, "Nyx")).toThrow(/introuvable/);
    expect(() => limited.createBoard("Nouveau")).toThrow(/Limité à un tableau/);
    expect(limited.search("Secret").length).toBe(0);
    expect(limited.card(mine.id).card.title).toBe("Carte de Todoom");
    expect(() => new Store(dir).restrictTo("Inconnu")).toThrow(/introuvable/);
  });
});

describe("labels and priorities from the command (TOD-96)", () => {
  const boardFile = () => JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));

  it("adds a label with the palette's next color, refuses a twin name or a bad color, and moves updatedAt on", () => {
    const before = boardFile().updatedAt;
    const out = store.addLabel("Todoom", "label", "  Doc  ");
    expect(out.labels).toEqual([
      { name: "Bug", color: "#f00" },
      { name: "Doc", color: "#ff4d2e" },
    ]);
    expect(boardFile().updatedAt > before).toBe(true);
    expect(store.addLabel("Todoom", "label", "UX", "#3A86FF").labels.at(-1)).toEqual({ name: "UX", color: "#3a86ff" });
    expect(() => store.addLabel("Todoom", "label", "doc")).toThrow(/existe déjà/);
    expect(() => store.addLabel("Todoom", "label", "Rouge", "red")).toThrow(/Couleur invalide/);
    expect(() => store.addLabel("Todoom", "label", "  ")).toThrow(/nom vide/);
  });

  it("renames and recolors a label; the cards keep it", () => {
    const card = store.create("Todoom", "Avec Bug", { labels: ["Bug"] });
    store.editLabel("Todoom", "label", "bug", { name: "Anomalie", color: "#00ff00" });
    expect(store.labels("Todoom").labels).toEqual([{ name: "Anomalie", color: "#00ff00" }]);
    expect(store.card(card.id).card.labels).toEqual(["l1"]);
    store.addLabel("Todoom", "label", "Doc");
    expect(() => store.editLabel("Todoom", "label", "Doc", { name: "anomalie" })).toThrow(/existe déjà/);
    expect(() => store.editLabel("Todoom", "label", "Doc", {})).toThrow(/Rien à modifier/);
  });

  it("removes a label from the board and from every card carrying it, archived ones too, with their history", () => {
    const a = store.create("Todoom", "A", { labels: ["Bug"] });
    const b = store.create("Todoom", "B", { labels: ["Bug"] });
    store.archive(b.id);
    const c = store.create("Todoom", "C");
    const out = store.removeLabel("Todoom", "label", "bug");
    expect(out).toMatchObject({ removed: "Bug", cards: 2, labels: [] });
    expect(onDisk(a.id).labels).toEqual([]);
    expect(onDisk(b.id).labels).toEqual([]);
    expect(onDisk(c.id).updatedAt).toBe(c.updatedAt);
    expect(store.history(store.board("Todoom"), a.id).some((e) => e.field === "labels")).toBe(true);
    // A deletion wants the exact name, not a start of it.
    store.addLabel("Todoom", "label", "Documentation");
    expect(() => store.removeLabel("Todoom", "label", "Doc")).toThrow(/introuvable.*nom exact/);
  });

  it("writes the default levels on the first change, adds the lowest, moves one up, and recolors", () => {
    expect(boardFile().priorities).toBeUndefined();
    store.addLabel("Todoom", "priority", "P4");
    expect(store.labels("Todoom").priorities.map((p) => p.name)).toEqual(["P1", "P2", "P3", "P4"]);
    // The default levels keep their fixed ids: the cards of P1 are still P1.
    expect(boardFile().priorities[0].id).toBe("p1");
    store.editLabel("Todoom", "priority", "P4", { position: 1, color: "#123456" });
    expect(store.labels("Todoom").priorities).toEqual([
      { name: "P4", color: "#123456" },
      { name: "P1", color: "#ff4d2e" },
      { name: "P2", color: "#ff9f1c" },
      { name: "P3", color: "#3ddc84" },
    ]);
    expect(() => store.editLabel("Todoom", "priority", "P4", { position: 9 })).toThrow(/Position invalide/);
  });

  it("removes a level: its cards have no priority any more", () => {
    const urgent = store.create("Todoom", "Urgent", { priority: "P1" });
    const other = store.create("Todoom", "Autre", { priority: "P2" });
    expect(store.removeLabel("Todoom", "priority", "P1")).toMatchObject({ cards: 1 });
    expect(onDisk(urgent.id).priority).toBeNull();
    expect(onDisk(other.id).priority).toBe("p2");
    expect(store.labels("Todoom").priorities.map((p) => p.name)).toEqual(["P2", "P3"]);
  });

  it("sets whether a card takes its priority's color", () => {
    expect(store.labels("Todoom").colorByPriority).toBe(true);
    expect(store.setColorByPriority("Todoom", false).colorByPriority).toBe(false);
    expect(boardFile().colorByPriority).toBe(false);
  });

  it("refuses an unknown label but says how to create it; creates it on the fly when asked", () => {
    expect(() => store.create("Todoom", "X", { labels: ["Nouvelle"] })).toThrow(/introuvable.*--create-labels/);
    expect(boardFile().labels).toHaveLength(1);
    const card = store.create("Todoom", "X", { labels: ["Nouvelle", "bug", "nouvelle"], createLabels: true });
    expect(card.labels).toEqual(["Nouvelle", "Bug"]);
    expect(boardFile().labels.map((l: { name: string; color: string }) => [l.name, l.color])).toEqual([
      ["Bug", "#f00"],
      ["Nouvelle", "#ff4d2e"],
    ]);
    const updated = store.update(card.id, { addLabels: ["Perf"], createLabels: true });
    expect(updated.labels).toEqual(["Nouvelle", "Bug", "Perf"]);
    expect(store.labels("Todoom").labels.at(-1)).toEqual({ name: "Perf", color: "#ff9f1c" });
  });

  it("creates no label for a card that is refused", () => {
    expect(() => store.create("Todoom", "   ", { labels: ["Fantôme"], createLabels: true })).toThrow(/titre/);
    expect(() => store.create("Todoom", "X", { labels: ["Fantôme"], createLabels: true, due: "demain" })).toThrow(/Échéance/);
    expect(() => store.create("Todoom", "X", { labels: ["Fantôme"], createLabels: true, priority: "P9" })).toThrow(/Priorité/);
    expect(boardFile().labels.map((l: { name: string }) => l.name)).toEqual(["Bug"]);
  });
});

describe("card actions of the app, from the command (TOD-99)", () => {
  it("sets a card's own color from the app's palette, or none", () => {
    const card = store.create("Todoom", "Couleur");
    expect(store.update(card.id, { color: "#3A86FF" }).color).toBe("#3a86ff");
    expect(onDisk(card.id).color).toBe("#3a86ff");
    expect(() => store.update(card.id, { color: "#123456" })).toThrow(/Couleur de carte invalide.*#ff4d2e/);
    expect(store.update(card.id, { color: null }).color).toBeNull();
  });

  it("duplicates a card: checklist unticked, without links, claim, branch or PR, at the bottom with the next number", () => {
    const other = store.create("Todoom", "Autre");
    const card = store.create("Todoom", "Original", { labels: ["Bug"], priority: "P1", description: "Texte" });
    store.checklist(card.id, { add: ["Un", "Deux"] });
    store.checklist(card.id, { check: ["1"] });
    store.link(card.id, "depends-on", other.id);
    store.update(card.id, { branch: "feat/x", mrUrl: "https://github.com/o/r/pull/1" });
    store.claim(card.id, {});
    const copy = store.duplicate(card.id);
    expect(copy).toMatchObject({ title: "Original (copie)", description: "Texte", labels: ["Bug"], priority: "P1", column: "À faire", links: [], branch: null, mergeRequest: null, claimedBy: null });
    expect(copy.checklist.map((i) => [i.text, i.done])).toEqual([["Un", false], ["Deux", false]]);
    expect(copy.ref).toBe("TOD-3");
    expect(copy.id).not.toBe(card.id);
    expect(copy.order).toBeGreaterThan(store.card(card.id).card.order);
    expect(store.duplicate(card.id, { column: "A verifier" }).column).toBe("A verifier");
  });

  it("duplicates onto another board, labels and priority by name", () => {
    mkdirSync(join(dir, "boards", "b2", "cards"), { recursive: true });
    writeFileSync(
      join(dir, "boards", "b2", "board.json"),
      JSON.stringify({ id: "b2", name: "Nyx", key: "NYX", columns: [{ id: "n0", name: "Idées" }], labels: [{ id: "x", name: "bug", color: "#f00" }] }),
    );
    const card = store.create("Todoom", "Original", { labels: ["Bug"], priority: "P2" });
    const copy = store.duplicate(card.id, { board: "Nyx" });
    expect(copy).toMatchObject({ board: "Nyx", column: "Idées", labels: ["bug"], priority: "P2", ref: "NYX-1" });
  });

  it("deletes for good only an archived card, with its comments, history and files", () => {
    const card = store.create("Todoom", "À jeter");
    store.comment(card.id, "Note");
    const file = join(dir, "note.txt");
    writeFileSync(file, "contenu");
    store.attach(card.id, file);
    expect(() => store.deleteCard(card.id)).toThrow(/pas archivée/);
    store.archive(card.id);
    expect(store.deleteCard(card.id)).toMatchObject({ deleted: card.id, title: "À jeter" });
    expect(existsSync(join(cardsDir(), `${card.id}.json`))).toBe(false);
    for (const kind of ["comments", "history", "attachments"]) expect(existsSync(join(dir, "boards", "b1", kind, card.id))).toBe(false);
    expect(() => store.card(card.id)).toThrow(/introuvable/);
  });

  it("deletes a comment of its own writer only, unless forced", () => {
    const card = store.create("Todoom", "Commentée");
    const mine = store.comment(card.id, "Le mien");
    const theirs = new Store(dir, { author: { host: "Autre-PC" }, tool: "cli" }).comment(card.id, "Le sien");
    expect(store.deleteComment(card.id, mine.id).comments.map((c) => c.text)).toEqual(["Le sien"]);
    expect(() => store.deleteComment(card.id, theirs.id)).toThrow(/signé Autre-PC/);
    expect(() => store.deleteComment(card.id, "inconnu")).toThrow(/introuvable/);
    expect(store.deleteComment(card.id, theirs.id, { force: true }).comments).toEqual([]);
  });

  it("corrects its own comment, keeping its date and saying when; not another's (TOD-165)", () => {
    const card = store.create("Todoom", "Corrigée");
    const mine = store.comment(card.id, "Brouilon");
    const theirs = new Store(dir, { author: { host: "Autre-PC" }, tool: "cli" }).comment(card.id, "Le sien");
    const edited = store.editComment(card.id, mine.id, "  Brouillon  ");
    expect(edited).toMatchObject({ id: mine.id, text: "Brouillon", createdAt: mine.createdAt });
    expect(edited.editedAt).toBeTruthy();
    expect(store.comments(store.card(card.id).board, card.id).find((c) => c.id === mine.id)).toMatchObject({ text: "Brouillon", editedAt: edited.editedAt });
    expect(() => store.editComment(card.id, theirs.id, "Non")).toThrow(/signé Autre-PC/);
    expect(() => store.editComment(card.id, mine.id, " ")).toThrow(/vide/);
  });

  it("attaches a file as the app does: cleaned name in the card's folder, type, size, author; lists and removes it", () => {
    const card = store.create("Todoom", "Avec fichier");
    const file = join(dir, "Capture d'écran (1).png");
    writeFileSync(file, Buffer.from([137, 80, 78, 71]));
    const a = store.attach(card.id, file);
    expect(a).toMatchObject({ name: "Capture d'écran (1).png", type: "image/png", size: 4 });
    expect(basename(a.path)).toBe(`${a.id}-Capture_d_ecran_1_.png`);
    expect(a.path.startsWith(join(dir, "boards", "b1", "attachments", card.id))).toBe(true);
    expect(readFileSync(a.path)).toEqual(Buffer.from([137, 80, 78, 71]));
    const meta = JSON.parse(readFileSync(join(dir, "boards", "b1", "attachments", card.id, `${a.id}.json`), "utf8"));
    expect(meta).toMatchObject({ id: a.id, cardId: card.id, file: basename(a.path), author: { host: expect.any(String) } });
    expect(store.detail(store.card(card.id).card, store.board("Todoom")).attachments).toEqual([{ id: a.id, name: a.name, type: "image/png", size: 4 }]);
    // A .json file is stored under another name: it would be read as data.
    const json = join(dir, "data.json");
    writeFileSync(json, "{}");
    expect(basename(store.attach(card.id, json).path)).toMatch(/-data\.json\.txt$/);
    expect(store.attachments(card.id).map((x) => x.name)).toEqual(["Capture d'écran (1).png", "data.json"]);
    expect(() => store.detach(card.id, "nope")).toThrow(/introuvable.*Capture/);
    expect(store.detach(card.id, "capture").attachments.map((x) => x.name)).toEqual(["data.json"]);
    expect(existsSync(a.path)).toBe(false);
  });

  it("refuses a file too big, a folder or a missing file", () => {
    const card = store.create("Todoom", "Refus");
    const big = join(dir, "gros.bin");
    writeFileSync(big, "");
    truncateSync(big, 10 * 1024 * 1024 + 1);
    expect(() => store.attach(card.id, big)).toThrow(/trop gros/);
    expect(() => store.attach(card.id, dir)).toThrow(/Pas un fichier/);
    expect(() => store.attach(card.id, join(dir, "absent.txt"))).toThrow(/introuvable/);
    expect(existsSync(join(dir, "boards", "b1", "attachments", card.id))).toBe(false);
  });
});

describe("a board's settings and life from the command (TOD-98)", () => {
  const boardFile = (id = "b1") => JSON.parse(readFileSync(join(dir, "boards", id, "board.json"), "utf8"));
  const addBoard = (id: string, name: string, extra: object = {}) => {
    mkdirSync(join(dir, "boards", id, "cards"), { recursive: true });
    writeFileSync(join(dir, "boards", id, "board.json"), JSON.stringify({ id, name, columns: [{ id: `${id}-c`, name: "À faire" }], labels: [], ...extra }));
  };

  it("renames a board and changes its key, as the app checks them", () => {
    addBoard("b2", "Nyx", { key: "NYX" });
    const card = store.create("Todoom", "Une carte");
    const before = boardFile().updatedAt;
    expect(store.updateBoard("Todoom", { name: "  Todoom 2 ", key: " td-2 " })).toMatchObject({ name: "Todoom 2", key: "TD2" });
    expect(boardFile().updatedAt > before).toBe(true);
    expect(store.card(card.id).card.number).toBe(1);
    expect(store.card("TD2-1").card.id).toBe(card.id);
    expect(() => store.updateBoard("Todoom 2", { name: "nyx" })).toThrow(/existe déjà/);
    expect(() => store.updateBoard("Todoom 2", { key: "nyx" })).toThrow(/déjà celle du tableau « Nyx »/);
    expect(() => store.updateBoard("Todoom 2", { key: "1AB" })).toThrow(/Clé invalide/);
    expect(() => store.updateBoard("Todoom 2", {})).toThrow(/Rien à modifier/);
  });

  it("sets the repository, the branch format, what a merge does, and when a dependency is done; removes them", () => {
    const out = store.updateBoard("Todoom", {
      repo: "https://github.com/o/r",
      branchFormat: "{ref}-{slug}",
      onMerge: "move",
      mergeColumn: "en cours",
      dependencyDoneAt: "review",
    });
    expect(out).toMatchObject({ repo: "https://github.com/o/r", branchFormat: "{ref}-{slug}", onMerge: { action: "move", column: "En cours" }, dependencyDoneAt: "review" });
    expect(boardFile()).toMatchObject({ onMerge: { action: "move", columnId: "doing" }, dependencyDoneAt: "review" });
    expect(() => store.updateBoard("Todoom", { repo: "pas une adresse" })).toThrow(/dépôt non reconnue/);
    expect(() => store.updateBoard("Todoom", { onMerge: "jamais" })).toThrow(/Choix : none, propose, move/);
    // The default values are not written, as in the app.
    store.updateBoard("Todoom", { repo: null, branchFormat: "{type}/{ref}-{slug}", onMerge: "propose", mergeColumn: "", dependencyDoneAt: "done" });
    const raw = boardFile();
    for (const k of ["repo", "branchFormat", "onMerge", "dependencyDoneAt"]) expect(raw).not.toHaveProperty(k);
    expect(raw.description).toBeUndefined();
  });

  it("refuses a done column for merged cards", () => {
    const raw = boardFile();
    raw.columns.push({ id: "done", name: "Terminé" });
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify(raw));
    expect(() => store.updateBoard("Todoom", { onMerge: "move", mergeColumn: "Terminé" })).toThrow(/colonne de fin/);
  });

  it("places a board before or after another in the sidebar", () => {
    addBoard("b2", "Nyx", { order: 1 });
    addBoard("b3", "Aube", { order: 2 });
    writeFileSync(join(dir, "boards", "b1", "board.json"), JSON.stringify({ ...boardFile(), order: 0 }));
    expect(store.placeBoard("Todoom", "after", "Aube")).toEqual(["Nyx", "Aube", "Todoom"]);
    expect(store.placeBoard("Aube", "before", "Nyx")).toEqual(["Aube", "Nyx", "Todoom"]);
    expect(() => store.placeBoard("Nyx", "before", "Nyx")).toThrow(/lui-même/);
  });

  it("puts a board in the trash for 30 days, restores it, and deletes for good only a trashed one", () => {
    const card = store.create("Todoom", "Dedans");
    store.comment(card.id, "Note");
    expect(() => store.purgeBoard("Todoom")).toThrow(/pas dans la corbeille/);
    const trashed = store.trashBoard("Todoom");
    expect(trashed.trashed).toBe(true);
    // purgeOn is a local day: compared as a day, so the test passes at any hour.
    expect(trashed.purgeOn).toBe(toISODate(new Date(Date.parse(boardFile().archivedAt) + 30 * 86_400_000)));
    expect(store.boards().map((b) => b.name)).toEqual([]);
    expect(store.restoreBoard("Todoom").trashed).toBe(false);
    store.trashBoard("Todoom");
    expect(store.purgeBoard("Todoom")).toMatchObject({ purged: "Todoom", cards: 1 });
    expect(existsSync(join(dir, "boards", "b1"))).toBe(false);
  });

  it("restores a board only if no other board took its name meanwhile", () => {
    store.trashBoard("Todoom");
    store.createBoard("Todoom");
    expect(() => store.restoreBoard("b1")).toThrow(/renomme/);
  });
});

describe("a key of its own for each board (TOD-274)", () => {
  const boardFile = (id: string) => JSON.parse(readFileSync(join(dir, "boards", id, "board.json"), "utf8"));
  const writeBoard = (id: string, board: object) => {
    mkdirSync(join(dir, "boards", id, "cards"), { recursive: true });
    writeFileSync(join(dir, "boards", id, "board.json"), JSON.stringify(board));
  };

  it("keeps the key of a board in the trash, in any case", () => {
    store.create("Todoom", "Dedans"); // gives the board its key, TOD
    store.createBoard("Autre");
    store.trashBoard("Todoom");
    expect(() => store.updateBoard("Autre", { key: "tod" })).toThrow(/déjà celle du tableau « Todoom »/);
    // A new board never gets it either.
    expect(store.createBoard("Todo").key).not.toBe("TOD");
  });

  it("brings a board back from the trash with a new key when another board took it meanwhile", () => {
    store.create("Todoom", "Dedans");
    store.trashBoard("Todoom");
    // Taken while it was in the trash: by another computer, or by hand.
    writeBoard("b2", { id: "b2", name: "Outil", key: "TOD", createdAt: "2026-06-01T00:00:00.000Z", columns: [{ id: "todo", name: "À faire" }], labels: [] });
    const back = store.restoreBoard("b1");
    expect(back.trashed).toBe(false);
    expect(boardFile("b1").key).toBe("TOD2");
    expect(boardFile("b2").key).toBe("TOD");
    expect(store.cards(store.board("Todoom")).map((c) => store.view(c, store.board("Todoom")).ref)).toEqual(["TOD2-1"]);
  });

  it("leads a short id to the board keeping the key when two carry it, as the app does, and says so in the check", () => {
    const mine = store.create("Todoom", "La mienne");
    writeBoard("b2", { id: "b2", name: "Outil", key: "tod", createdAt: "2099-01-01T00:00:00.000Z", columns: [{ id: "todo", name: "À faire" }], labels: [] });
    expect(store.card("TOD-1").card.id).toBe(mine.id);
    const { findings } = store.checkFolder();
    expect(findings.map((f) => f.message)).toContain(
      "La clé TOD est celle de plusieurs tableaux : « Todoom » la garde, l'application donne une autre clé à Outil",
    );
  });
});

describe("a board's former keys (TOD-277)", () => {
  const boardFile = (id: string) => JSON.parse(readFileSync(join(dir, "boards", id, "board.json"), "utf8"));

  it("keeps the key a board leaves: its old short ids still lead to its cards, and no other board may take it", () => {
    const card = store.create("Todoom", "Capteur"); // TOD-1
    store.updateBoard("Todoom", { key: "TS" });
    expect(boardFile("b1")).toMatchObject({ key: "TS", formerKeys: ["TOD"] });
    expect(store.card("TOD-1").card.id).toBe(card.id);
    expect(store.card("ts-1").card.id).toBe(card.id);
    store.createBoard("Autre");
    expect(() => store.updateBoard("Autre", { key: "tod" })).toThrow(/réservée : c'est une ancienne clé du tableau « Todoom »/);
    // A new board is never given it either.
    expect(store.createBoard("Todo").key).not.toBe("TOD");
    // The board itself may take it back: TS then becomes the former key.
    store.updateBoard("Todoom", { key: "TOD" });
    expect(boardFile("b1")).toMatchObject({ key: "TOD", formerKeys: ["TS"] });
  });

  it("finds an archived card filed away by its old short id too", () => {
    const card = store.create("Todoom", "Rangée");
    store.updateBoard("Todoom", { key: "TS" });
    store.archive(card.id);
    expect(store.anyCard("TOD-1").card.id).toBe(card.id);
  });
});

describe("a board's columns from the command (TOD-97)", () => {
  const boardFile = () => JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
  const names = () => store.columns("Todoom").columns.map((c) => c.name);

  it("lists the columns with their sort, limit, archiving and cards", () => {
    store.create("Todoom", "Une");
    expect(store.columns("Todoom").columns[0]).toEqual({ name: "À faire", sort: "manual", sortChosen: false, limit: null, archiveAfter: null, collapsed: false, role: "todo", roleChosen: false, cards: 1 });
    expect(store.columns("Todoom").columns[2]).toMatchObject({ role: "review", roleChosen: false });
    expect(store.columns("Todoom").columns[2]).toMatchObject({ name: "A verifier", sort: "manual" });
  });

  it("adds a column at the end or next to another, with its settings; a name no other column has", () => {
    const before = boardFile().updatedAt;
    store.addColumn("Todoom", "  Terminé ");
    expect(boardFile().updatedAt > before).toBe(true);
    store.addColumn("Todoom", "Backlog", { before: "à faire", sort: "due", limit: 5, archiveAfter: 30 });
    expect(names()).toEqual(["Backlog", "À faire", "En cours", "A verifier", "Terminé"]);
    expect(store.columns("Todoom").columns[0]).toMatchObject({ sort: "due", sortChosen: true, limit: 5, archiveAfter: 30 });
    expect(() => store.addColumn("Todoom", "terminé")).toThrow(/existe déjà/);
    expect(() => store.addColumn("Todoom", "X", { sort: "random" })).toThrow(/Tri inconnu/);
    expect(() => store.addColumn("Todoom", "X", { limit: 0 })).toThrow(/entier au moins égal à 1/);
    expect(() => store.addColumn("Todoom", "X", { before: "en cours", after: "à faire" })).toThrow(/pas les deux/);
  });

  it("gives a column a role, or back to the one of its name (TOD-205)", () => {
    store.addColumn("Todoom", "Give Up");
    expect(store.columns("Todoom").columns[3]).toMatchObject({ name: "Give Up", role: "abandoned", roleChosen: false });
    store.editColumn("Todoom", "en cours", { role: "abandoned" });
    expect(boardFile().columns[1]).toMatchObject({ name: "En cours", role: "abandoned" });
    expect(store.columns("Todoom").columns[1]).toMatchObject({ role: "abandoned", roleChosen: true });
    store.editColumn("Todoom", "en cours", { role: null });
    expect(boardFile().columns[1].role).toBeUndefined();
    expect(store.columns("Todoom").columns[1]).toMatchObject({ role: "doing", roleChosen: false });
    expect(() => store.editColumn("Todoom", "en cours", { role: "later" })).toThrow(/Rôle inconnu/);
    // An abandoned column is no column for a merged card.
    expect(() => store.updateBoard("Todoom", { onMerge: "move", mergeColumn: "Give Up" })).toThrow(/colonne de fin/);
  });

  it("renames, moves and sets a column; null removes a limit; the cards stay in it", () => {
    const card = store.create("Todoom", "En cours", { column: "En cours" });
    store.editColumn("Todoom", "en cours", { name: "Doing", limit: 3 });
    store.editColumn("Todoom", "doing", { after: "A verifier" });
    expect(names()).toEqual(["À faire", "A verifier", "Doing"]);
    expect(store.card(card.id).card.columnId).toBe("doing");
    store.editColumn("Todoom", "doing", { limit: null });
    expect(boardFile().columns[2]).toEqual({ id: "doing", name: "Doing" });
    expect(() => store.editColumn("Todoom", "doing", { name: "a verifier" })).toThrow(/existe déjà/);
    expect(() => store.editColumn("Todoom", "doing", {})).toThrow(/Rien à modifier/);
  });

  it("folds a column and opens it again, as the app's ⋯ › Replier (TOD-112)", () => {
    store.addColumn("Todoom", "Terminé", { collapsed: true });
    expect(store.columns("Todoom").columns[3]).toMatchObject({ name: "Terminé", collapsed: true });
    expect(boardFile().columns[3]).toMatchObject({ name: "Terminé", collapsed: true });
    store.editColumn("Todoom", "en cours", { collapsed: true });
    expect(store.columns("Todoom").columns.map((c) => c.collapsed)).toEqual([false, true, false, true]);
    // Opened: the key goes, as a column never folded.
    store.editColumn("Todoom", "terminé", { collapsed: false });
    expect(boardFile().columns[3]).toEqual({ id: boardFile().columns[3].id, name: "Terminé" });
    // A column the app opened (collapsed: false) reads as open too.
    store.editColumn("Todoom", "en cours", { collapsed: false });
    expect(store.columns("Todoom").columns[1].collapsed).toBe(false);
    // Created open by default.
    store.addColumn("Todoom", "Backlog");
    expect(store.columns("Todoom").columns[4].collapsed).toBe(false);
  });

  it("back to « by hand », the cards keep the place the sort gave them", () => {
    const low = store.create("Todoom", "Basse", { priority: "P3" });
    const high = store.create("Todoom", "Haute", { priority: "P1" });
    store.editColumn("Todoom", "À faire", { sort: "priority" });
    store.editColumn("Todoom", "À faire", { sort: "manual" });
    expect(store.cards(store.board("Todoom")).map((c) => c.id)).toEqual([high.id, low.id]);
    expect(boardFile().columns[0].sort).toBe("manual");
  });

  it("deletes a column: its cards are archived, not deleted; a board keeps one column", () => {
    const a = store.create("Todoom", "A", { column: "En cours" });
    const b = store.create("Todoom", "B", { column: "En cours" });
    store.archive(b.id);
    const out = store.removeColumn("Todoom", "En cours");
    expect(out).toMatchObject({ removed: "En cours", archived: 1 });
    expect(onDisk(a.id).archivedAt).not.toBeNull();
    expect(names()).toEqual(["À faire", "A verifier"]);
    store.removeColumn("Todoom", "A verifier");
    expect(() => store.removeColumn("Todoom", "À faire")).toThrow(/seule colonne/);
    // Restored, the card comes back to the first column.
    expect(store.restore(a.id).column).toBe("À faire");
  });
});

describe("the app's pages, read from the command (TOD-101)", () => {
  const isoDay = (offset: number) => {
    const d = new Date();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  };

  it("activity: what was done today, newest first, filtered by kind, writer and period", () => {
    const a = store.create("Todoom", "Une");
    store.move(a.id, "En cours");
    store.comment(a.id, "Fait.");
    const all = store.activity();
    expect(all.total).toBe(3);
    expect(all.items.map((i) => i.kind)).toEqual(["comment", "moved", "created"]);
    expect(all.items[1]).toMatchObject({ ref: a.ref, board: "Todoom", title: "Une", field: "column", from: "À faire", to: "En cours" });
    expect(all.items[1].tool).toBeDefined();
    expect(all.writers[0].count).toBe(3);
    expect(store.activity({ kind: "comment" }).items).toEqual([expect.objectContaining({ kind: "comment", comment: "Fait." })]);
    expect(store.activity({ limit: 1 })).toMatchObject({ total: 3, items: [expect.objectContaining({ kind: "comment" })] });
    expect(store.activity({ who: "personne-ici" }).total).toBe(0);
    expect(store.activity({ period: "yesterday" }).total).toBe(0);
    expect(() => store.activity({ period: "month" })).toThrow(/Période inconnue/);
    expect(() => store.activity({ kind: "x" })).toThrow(/Type inconnu/);
  });

  it("activity: a card held with nothing written on it for a day is flagged", () => {
    const a = store.create("Todoom", "Oubliée");
    const old = { ...onDisk(a.id), id: "old1", number: 99, claimedBy: { host: "PC-2", agent: "Claude", at: "2020-01-01T00:00:00.000Z" } };
    writeFileSync(join(cardsDir(), "old1.json"), JSON.stringify(old));
    expect(store.activity().staleClaims).toEqual([expect.objectContaining({ title: "Oubliée", claimedBy: expect.stringContaining("PC-2"), quietSince: "2020-01-01T00:00:00.000Z" })]);
  });

  it("graph: the ready cards, what they unblock, the longest chain", () => {
    const a = store.create("Todoom", "A");
    const b = store.create("Todoom", "B");
    const c = store.create("Todoom", "C");
    store.create("Todoom", "Seule");
    store.link(b.id, "depends-on", a.id);
    store.link(c.id, "depends-on", b.id);
    const g = store.graph("Todoom");
    expect(g.ready).toEqual([a.ref]);
    expect(g.longestChain).toEqual([a.ref, b.ref, c.ref]);
    expect(g.edges).toEqual(expect.arrayContaining([{ from: a.ref, to: b.ref }, { from: b.ref, to: c.ref }]));
    expect(g.nodes.find((n) => n.ref === a.ref)).toMatchObject({ state: "todo", ready: true, unblocks: 2, layer: 0 });
    expect(g.nodes.find((n) => n.ref === b.ref)).toMatchObject({ state: "blocked", ready: false, layer: 1 });
    expect(g.nodes.map((n) => n.title)).not.toContain("Seule");
    expect(g.cycles).toEqual([]);
  });

  it("due: late, today and the coming days, open cards only", () => {
    store.create("Todoom", "En retard", { due: "2020-01-01" });
    store.create("Todoom", "Aujourd'hui", { due: isoDay(0) });
    store.create("Todoom", "Bientôt", { due: isoDay(3) });
    store.create("Todoom", "Plus tard", { due: isoDay(30) });
    const archived = store.create("Todoom", "Archivée", { due: "2020-01-01" });
    store.archive(archived.id);
    const due = store.due();
    expect(due.today).toBe(isoDay(0));
    expect(due.overdue.map((d) => d.title)).toEqual(["En retard"]);
    expect(due.dueToday.map((d) => d.title)).toEqual(["Aujourd'hui"]);
    expect(due.soon.map((d) => d.title)).toEqual(["Bientôt"]);
    expect(due.overdue[0]).toMatchObject({ board: "Todoom", column: "À faire", due: "2020-01-01", claimedBy: null });
    expect(store.due({ days: 40 }).soon.map((d) => d.title)).toEqual(["Bientôt", "Plus tard"]);
    expect(() => store.due({ days: -1 })).toThrow(/Jours/);
  });

  it("metrics: cards by column, open, late, finished per week, durations", () => {
    store.addColumn("Todoom", "Terminé");
    const a = store.create("Todoom", "Finie");
    store.move(a.id, "En cours");
    store.move(a.id, "Terminé");
    store.create("Todoom", "En retard", { due: "2020-01-01" });
    const m = store.metrics("Todoom");
    expect(m.byColumn).toEqual([
      { column: "À faire", cards: 1 },
      { column: "En cours", cards: 0 },
      { column: "A verifier", cards: 0 },
      { column: "Terminé", cards: 1 },
    ]);
    expect(m).toMatchObject({ board: "Todoom", open: 1, overdue: 1 });
    expect(m.finishedPerWeek).toHaveLength(8);
    expect(m.finishedPerWeek.reduce((n, w) => n + w.count, 0)).toBe(1);
    expect(m.cycleTime).toMatchObject({ finished: 1, meanDays: 0, medianDays: 0 });
    expect(m.oldestOpen.map((o) => o.title)).toEqual(["En retard"]);
    const all = store.allMetrics();
    expect(all.total).toMatchObject({ open: 1, overdue: 1 });
    expect(all.boards).toHaveLength(1);
  });
});

describe("numbers gone to the archive (TOD-124)", () => {
  it("are kept on the board when a card is archived, and never given again", () => {
    const a = store.create("Todoom", "Un");
    const b = store.create("Todoom", "Deux");
    expect(b.ref).toBe("TOD-2");
    store.archive(b.id);
    const board = JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8"));
    expect(board.archivedNumber).toBe(2);
    // The archived card no longer read (as once it is in the archive, TOD-122): 2 is still taken.
    rmSync(join(cardsDir(), `${b.id}.json`));
    expect(store.create("Todoom", "Trois").ref).toBe("TOD-3");
    expect(store.duplicate(a.ref ?? a.id).ref).toBe("TOD-4");
    // Archiving a lower number leaves it as it is.
    store.archive(a.id);
    expect(JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8")).archivedNumber).toBe(2);
  });
});

describe("the shared settings from the command (TOD-100)", () => {
  const settingsFile = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));

  it("reads every known setting, with its default when none was chosen", () => {
    const s = store.settings();
    expect(s.chosen).toEqual([]);
    expect(s.settings).toMatchObject({
      language: "system",
      theme: "dark",
      compact: false,
      backgroundDim: 0.45,
      myWorkColumns: ["En cours", "A verifier", "In progress", "To review"],
      "notifications.due": true,
      "reviewNotifications.ciFailed": true,
      boardTemplate: "dev",
      snapshotKeep: 14,
      captureBoard: "Todoom",
      weeklySummary: true,
      background: null,
    });
  });

  it("changes settings as the app writes them, keeps the others, and null puts one back to its default", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ background: null, backgroundDim: 0.3, language: "en", notifications: { columns: ["Echec"] }, updatedAt: "2026-01-01T00:00:00.000Z" }));
    store.setSettings({ weeklySummary: "off", "notifications.due": false, myWorkColumns: "En cours, A verifier", snapshotKeep: "30", captureBoard: "todoom", boardTemplate: "Todoom" }, { shared: true });
    const file = settingsFile();
    expect(file).toMatchObject({ backgroundDim: 0.3, language: "en", weeklySummary: false, notifications: { columns: ["Echec"], due: false }, myWorkColumns: ["En cours", "A verifier"], snapshotKeep: 30, captureBoard: "b1", boardTemplate: "copy:b1" });
    expect(file.updatedAt > "2026-01-01T00:00:00.000Z").toBe(true);
    const s = store.settings();
    expect(s.settings).toMatchObject({ captureBoard: "Todoom", boardTemplate: "copy:Todoom", weeklySummary: false });
    expect(s.chosen).toContain("notifications.due");
    store.setSettings({ "notifications.due": null, "notifications.columns": null, language: "system" }, { shared: true });
    expect(settingsFile().notifications).toBeUndefined();
    expect(settingsFile().language).toBeNull();
  });

  it("chooses a palette for this computer, shown with its default (TOD-132)", () => {
    expect((store.settings().settings as Record<string, unknown>).palette).toBe("base");
    store.setSettings({ palette: "foret" });
    expect((store.settings().settings as Record<string, unknown>).palette).toBe("foret");
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });

  it("refuses an unknown key, a bad value, the background, and writes nothing then", () => {
    expect(() => store.setSettings({ colour: "red" })).toThrow(/Réglage inconnu/);
    expect(() => store.setSettings({ background: null })).toThrow(/dans l'application/);
    expect(() => store.setSettings({ theme: "pink" })).toThrow(/dark, light, system/);
    expect(() => store.setSettings({ palette: "pink" })).toThrow(/base, foret/);
    expect(() => store.setSettings({ inbox: "peut-être" })).toThrow(/on ou off/);
    expect(() => store.setSettings({ snapshotKeep: 0 })).toThrow(/de 7 à 365/);
    expect(() => store.setSettings({ compact: true, backgroundDim: 2 })).toThrow(/de 0 à 0.9/);
    expect(() => store.setSettings({ captureBoard: "Inconnu" })).toThrow(/introuvable/);
    expect(() => store.setSettings({})).toThrow(/Rien à modifier/);
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });

  it("never writes over a settings file it can't read", () => {
    writeFileSync(join(dir, "settings.json"), '{"language": "fr", "backgr');
    expect(() => store.settings()).toThrow(/illisible/);
    expect(() => store.setSettings({ inbox: false })).toThrow(/illisible/);
    expect(readFileSync(join(dir, "settings.json"), "utf8")).toBe('{"language": "fr", "backgr');
  });
});

describe("this computer's settings from the command (TOD-121)", () => {
  const shared = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  const mine = () => JSON.parse(readFileSync(localFile, "utf8"));
  const sharedFile = (content: object) => writeFileSync(join(dir, "settings.json"), JSON.stringify({ background: null, backgroundDim: 0.45, language: null, updatedAt: "2026-01-01T00:00:00.000Z", ...content }));

  it("changes this computer only by default, with only what changed, the shared settings untouched", () => {
    sharedFile({ theme: "dark", compact: true });
    const s = store.setSettings({ theme: "light", "notifications.due": false });
    expect(mine()).toEqual({ theme: "light", notifications: { due: false } });
    expect(shared()).toMatchObject({ theme: "dark", compact: true, updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(s.settings).toMatchObject({ theme: "light", compact: true, "notifications.due": false });
    expect(s.origin).toMatchObject({ theme: "computer", "notifications.due": "computer", compact: "shared", language: "default" });
    expect(s.computerFile).toBe(localFile);
  });

  it("follows the shared settings for the rest, even once they change", () => {
    sharedFile({ theme: "dark" });
    store.setSettings({ compact: true });
    store.setSettings({ theme: "system" }, { shared: true });
    expect(store.settings().settings).toMatchObject({ theme: "system", compact: true });
    expect(mine()).toEqual({ compact: true });
  });

  it("puts a setting back to the shared one with reset, and to its default on this computer with null", () => {
    sharedFile({ theme: "light", myWorkColumns: ["Echec"] });
    store.setSettings({ theme: "dark", myWorkColumns: null });
    expect(mine()).toEqual({ theme: "dark", myWorkColumns: null });
    expect(store.settings().settings).toMatchObject({ theme: "dark", myWorkColumns: ["En cours", "A verifier", "In progress", "To review"] });
    const s = store.setSettings({}, { reset: ["theme", "myWorkColumns"] });
    expect(mine()).toEqual({});
    expect(s.settings).toMatchObject({ theme: "light", myWorkColumns: ["Echec"] });
    expect(s.origin.theme).toBe("shared");
    // Back to the shared value: not kept as this computer's own.
    store.setSettings({ theme: "dark" });
    store.setSettings({ theme: "light" });
    expect(mine()).toEqual({});
  });

  it("writes the settings of the whole folder to the shared file, always", () => {
    sharedFile({});
    const s = store.setSettings({ inbox: false, weeklySummary: "off" });
    expect(shared()).toMatchObject({ inbox: false, weeklySummary: false });
    expect(existsSync(localFile)).toBe(false);
    expect(s.sharedOnly).toEqual(["readingCopy", "weeklySummary", "inbox"]);
    expect(() => store.setSettings({}, { reset: ["inbox"] })).toThrow(/tous les ordinateurs/);
    expect(() => store.setSettings({}, { reset: ["colour"] })).toThrow(/Réglage inconnu/);
    expect(() => store.setSettings({}, { reset: ["theme"], shared: true })).toThrow(/sans shared/);
  });

  it("ignores this computer's file it can't read, says so, and never writes over it", () => {
    sharedFile({ theme: "light" });
    writeFileSync(localFile, '{"theme": "da');
    const s = store.settings();
    expect(s.settings).toMatchObject({ theme: "light" });
    expect(s.computerFileProblem).toMatch(/invalid_json/);
    expect(() => store.setSettings({ compact: true })).toThrow(/illisibles/);
    expect(() => store.setSettings({}, { reset: ["theme"] })).toThrow(/illisibles/);
    expect(readFileSync(localFile, "utf8")).toBe('{"theme": "da');
    // Too big: ignored too.
    writeFileSync(localFile, " ".repeat(5 * 1024 * 1024 + 1));
    expect(store.settings().computerFileProblem).toMatch(/trop gros/);
    writeFileSync(localFile, '{"theme": "da');
    // The shared settings can still be changed.
    store.setSettings({ inbox: false });
    store.setSettings({ compact: true }, { shared: true });
    expect(shared()).toMatchObject({ inbox: false, compact: true });
  });

  it("reads the language and the snapshots kept of this computer", () => {
    sharedFile({ language: "en", snapshotKeep: 30 });
    store.setSettings({ language: "fr", snapshotKeep: 8 });
    expect(store.settings().settings).toMatchObject({ language: "fr", snapshotKeep: 8 });
    expect(() => store.card("TOD-999")).toThrow(/introuvable|not found/);
  });
});

describe("export (TOD-109)", () => {
  it("writes the board as the app's Markdown, details on demand, archived cards left out", () => {
    const card = store.create("Todoom", "Réparer la synchro", { description: "Le détail", labels: ["Bug"] });
    store.checklist(card.id, { add: ["Étape"] });
    const gone = store.create("Todoom", "Ancienne carte");
    store.archive(gone.id);
    const md = store.exportBoard("todoom");
    expect(md).toMatch(/^# Todoom\n/);
    expect(md).toContain("## À faire (1)");
    expect(md).toMatch(new RegExp(`- \\*\\*${card.ref}\\*\\* Réparer la synchro — Bug · ☑ 0/1`));
    expect(md).not.toContain("Le détail");
    expect(md).not.toContain("Ancienne carte");
    const detailed = store.exportBoard("todoom", { details: true });
    expect(detailed).toContain("  Le détail");
    expect(detailed).toContain("  - [ ] Étape");
  });

  it("writes CSV for a spreadsheet: byte-order mark, « ; », a line per card", () => {
    store.create("Todoom", "=1+1; oui", { priority: "P1" });
    const csv = store.exportBoard("todoom", { format: "csv" });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines).toHaveLength(2);
    // A cell that looks like a formula stays text.
    expect(lines[1]).toContain(`"'=1+1; oui";À faire;P1`);
  });

  it("follows the interface language", () => {
    store.setSettings({ language: "en" });
    expect(store.exportBoard("todoom", { format: "csv" })).toContain("Title");
  });
});

describe("import (TOD-109)", () => {
  const trello = {
    name: "Projet Trello",
    lists: [
      { id: "L1", name: "To Do", pos: 1 },
      { id: "L2", name: "Done", pos: 2 },
      { id: "L3", name: "Vieille liste", closed: true, pos: 3 },
    ],
    labels: [{ id: "G", name: "", color: "green" }, { id: "R", name: "Urgent", color: "red" }],
    cards: [
      { id: "C1", name: "Première", desc: "Texte", idList: "L1", idLabels: ["R", "G"], due: "2026-12-24T10:00:00.000Z", pos: 1 },
      { id: "C2", name: "Finie", idList: "L2", pos: 1 },
      { id: "C3", name: "Rangée", idList: "L3", pos: 1 },
    ],
    checklists: [{ idCard: "C1", checkItems: [{ name: "A", state: "complete", pos: 1 }, { name: "B", state: "incomplete", pos: 2 }] }],
    actions: [{ type: "commentCard", date: "2026-11-01T09:00:00.000Z", data: { card: { id: "C1" }, text: "Bien vu" }, memberCreator: { fullName: "Alice" } }],
  };
  const file = (name: string, content: string) => {
    mkdirSync(join(dir, "in"), { recursive: true });
    const path = join(dir, "in", name);
    writeFileSync(path, content);
    return path;
  };
  const boardCount = () => store.boards(true).length;

  it("makes a board from a Trello export, as the app does", () => {
    const result = store.importBoard(file("trello.json", "\uFEFF" + JSON.stringify(trello)));
    expect(result.imported).toEqual({ source: "trello", cards: 3, comments: 1 });
    const board = store.board("Projet Trello");
    expect(board.key).toBeTruthy();
    expect(board.columns.map((c) => [c.name, !!c.collapsed])).toEqual([["To Do", false], ["Done", true]]);
    expect(board.labels.map((l) => l.name)).toEqual(["green", "Urgent"]);
    const cards = store.cards(board);
    const first = cards.find((c) => c.title === "Première")!;
    expect(first).toMatchObject({ number: 1, description: "Texte", due: "2026-12-24", labels: [board.labels[1].id, board.labels[0].id] });
    expect(first.checklist.map((i) => [i.text, i.done])).toEqual([["A", true], ["B", false]]);
    expect(cards.find((c) => c.title === "Rangée")!.archivedAt).toBeTruthy();
    const [comment] = store.comments(board, first.id);
    expect(comment).toMatchObject({ createdAt: "2026-11-01T09:00:00.000Z", text: "**Alice** (Trello) :\n\nBien vu" });
    // Each card reads back as the app would read it.
    for (const c of cards) expect(cardProblem(onDiskIn(board.id, c.id))).toBeNull();
  });

  it("makes a board from GitLab issues (CSV), named after the file unless told otherwise", () => {
    const path = file("issues.csv", "Title,State,Labels,Description\nOuvert,opened,\"Bug, doing\",Corps\nFermé,closed,,\n");
    const result = store.importBoard(path, { name: "Mon GitLab" });
    expect(result.imported).toEqual({ source: "gitlab", cards: 2, comments: 0 });
    const board = store.board("Mon GitLab");
    const cards = store.cards(board);
    const column = (title: string) => board.columns.find((c) => c.id === cards.find((x) => x.title === title)!.columnId)!.name;
    expect(column("Ouvert")).toBe("En cours");
    expect(column("Fermé")).toBe("Terminé");
  });

  it("refuses a file it can't read, an empty one, a name taken, and writes nothing then", () => {
    const before = boardCount();
    expect(() => store.importBoard(file("bad.json", "{ pas du json"))).toThrow(/pas du JSON lisible/);
    expect(() => store.importBoard(file("other.json", '{"name": "x"}'))).toThrow(/pas un export de tableau Trello/);
    expect(() => store.importBoard(file("empty.json", JSON.stringify({ ...trello, cards: [] })))).toThrow(/aucune carte/);
    expect(() => store.importBoard(file("taken.json", JSON.stringify({ ...trello, name: "todoom" })))).toThrow(/existe déjà/);
    expect(() => store.importBoard(join(dir, "nope.json"))).toThrow(/introuvable/);
    expect(() => store.importBoard(dir)).toThrow(/Pas un fichier/);
    expect(boardCount()).toBe(before);
    expect(readdirSync(join(dir, "boards"))).toEqual(["b1"]);
  });

  it("cuts a text over its limit rather than writing a card nobody would read (TOD-153)", () => {
    const long = { ...trello, cards: [...trello.cards, { id: "C4", name: "x".repeat(600), idList: "L1" }] };
    const { name } = store.importBoard(file("long.json", JSON.stringify(long)));
    expect(store.cards(store.board(name)).some((c) => c.title === "x".repeat(500))).toBe(true);
  });

  it("imports everything around a comment whose date can't be read (TOD-187)", () => {
    const actions = ["2026-99-99T10:00:00Z", "hier"].map((date) => ({ type: "commentCard", date, data: { card: { id: trello.cards[0].id }, text: "Sans date" } }));
    const { name, imported } = store.importBoard(file("dates.json", JSON.stringify({ ...trello, name: "Dates", actions })));
    expect(imported).toEqual({ source: "trello", cards: 3, comments: 2 });
    expect(store.cards(store.board(name))).toHaveLength(3);
  });

  it("refuses a file over 20 MB", () => {
    const big = file("big.json", "");
    truncateSync(big, 20 * 1024 * 1024 + 1);
    expect(() => store.importBoard(big)).toThrow(/trop gros/);
  });

  it("is not for a store restricted to one board", () => {
    store.restrictTo("Todoom");
    expect(() => store.importBoard(file("t.json", JSON.stringify(trello)))).toThrow(/Limité à un tableau/);
  });
});

describe("snapshots (TOD-109)", () => {
  let snaps: string;
  beforeEach(() => {
    snaps = mkdtempSync(join(tmpdir(), "todoom-snaps-"));
    store.snapshotDir = join(snaps, "snapshots");
  });
  afterEach(() => rmSync(snaps, { recursive: true, force: true }));

  it("finds them where the app keeps them on this computer", () => {
    const expected = process.platform === "win32" ? /AppData[\\/]Local[\\/]fr\.devsecopsforce\.todoom[\\/]snapshots$/ : /fr\.devsecopsforce\.todoom\/snapshots$/;
    expect(defaultSnapshotDir()).toMatch(expected);
    expect(store.snapshots()).toEqual({ dir: store.snapshotDir, snapshots: [] });
  });

  it("takes one as the app does, and lists them newest first", () => {
    store.create("Todoom", "Gardée");
    writeFileSync(join(dir, "boards", "b1", "cards", "broken.json"), "{ abîmé");
    mkdirSync(join(dir, ".presence"));
    writeFileSync(join(dir, ".presence", "PC.json"), "{}");
    mkdirSync(join(store.snapshotDir), { recursive: true });
    writeFileSync(join(store.snapshotDir, "2026-01-01.json"), "{}");
    writeFileSync(join(store.snapshotDir, "pas un nom.json"), "{}");
    const { name, files } = store.takeSnapshot();
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_manual$/);
    const saved = JSON.parse(readFileSync(join(store.snapshotDir, `${name}.json`), "utf8"));
    expect(saved).toMatchObject({ version: 1, host: expect.any(String) });
    // The board and the card (with its history), not the broken card nor the presence file.
    expect(Object.keys(saved.files).sort()).toEqual(expect.arrayContaining(["boards/b1/board.json"]));
    expect(Object.keys(saved.files).some((p) => p.includes("broken") || p.startsWith(".presence"))).toBe(false);
    expect(files).toBe(Object.keys(saved.files).length);
    const list = store.snapshots().snapshots;
    expect(list.map((s) => s.name)).toEqual([name, "2026-01-01"]);
    expect(list[0]).toMatchObject({ kind: "manual", time: expect.stringMatching(/^\d{2}:\d{2}$/) });
    expect(list[1]).toMatchObject({ kind: "daily", day: "2026-01-01", time: null });
  });

  it("keeps only as many daily ones as the setting says, seven at least (TOD-188)", () => {
    const daily = () => store.snapshots().snapshots.filter((s) => s.kind === "daily").map((s) => s.name);
    store.setSettings({ snapshotKeep: 8 });
    mkdirSync(store.snapshotDir, { recursive: true });
    for (let day = 10; day < 20; day++) writeFileSync(join(store.snapshotDir, `2026-01-${day}.json`), "{}");
    store.takeSnapshot();
    expect(daily()).toHaveLength(8);
    // A shared settings file written with less: refused by the command, and not followed when it is there.
    expect(() => store.setSettings({ snapshotKeep: 1 })).toThrow(/de 7 à 365/);
    store.setSettings({ snapshotKeep: null });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ snapshotKeep: 1 }));
    store.takeSnapshot();
    expect(daily()).toHaveLength(7);
  });

  it("restores one: files written back, those made since removed, the current state kept first", () => {
    const kept = store.create("Todoom", "Gardée");
    // In the shared settings: this computer's own aren't in a snapshot.
    store.setSettings({ snapshotKeep: 10 }, { shared: true });
    const { name } = store.takeSnapshot();
    store.setSettings({ snapshotKeep: 20 }, { shared: true });
    store.update(kept.id, { title: "Changée" });
    const added = store.create("Todoom", "Ajoutée");
    store.comment(kept.id, "Après coup");
    writeFileSync(join(cardsDir(), `${kept.id}.json`), "{ abîmé"); // unreadable since: written over anyway
    mkdirSync(join(dir, ".presence"));
    writeFileSync(join(dir, ".presence", "PC.json"), '{"host":"PC"}');
    mkdirSync(join(dir, "boards", "b1", "agents"));
    writeFileSync(join(dir, "boards", "b1", "agents", "PC-agent.json"), "{}");
    const result = store.restoreSnapshot(name);
    expect(result).toMatchObject({ restored: name, removed: expect.any(Number) });
    expect(result.removed).toBeGreaterThanOrEqual(2);
    expect(onDisk(kept.id).title).toBe("Gardée");
    expect(store.settings().settings).toMatchObject({ snapshotKeep: 10 });
    expect(existsSync(join(cardsDir(), `${added.id}.json`))).toBe(false);
    expect(store.comments(store.board("Todoom"), kept.id)).toEqual([]);
    // Presence and the agent's state are not data a snapshot holds.
    expect(readFileSync(join(dir, ".presence", "PC.json"), "utf8")).toBe('{"host":"PC"}');
    expect(existsSync(join(dir, "boards", "b1", "agents", "PC-agent.json"))).toBe(true);
    // The state before the restore can itself be restored.
    expect(result.before).toMatch(/_before-restore$/);
    store.restoreSnapshot(result.before);
    expect(existsSync(join(cardsDir(), `${added.id}.json`))).toBe(true);
  });

  it("refuses a bad name, an unknown one, and a snapshot that would write outside the data files", () => {
    expect(() => store.restoreSnapshot("../settings")).toThrow(/Nom d'instantané refusé/);
    expect(() => store.restoreSnapshot("2020-01-01")).toThrow(/introuvable/);
    mkdirSync(store.snapshotDir, { recursive: true });
    const put = (n: string, files: unknown) => writeFileSync(join(store.snapshotDir, `${n}.json`), JSON.stringify({ version: 1, files }));
    put("2020-01-02", { "boards/b1/board.json": "{}", "../evil.json": "{}" });
    put("2020-01-04", { "boards/b1/cards/x.json": "{ abîmé" });
    put("2020-01-05", ["boards/b1/board.json"]);
    writeFileSync(join(store.snapshotDir, "2020-01-06.json"), "{ abîmé");
    expect(() => store.restoreSnapshot("2020-01-02")).toThrow(/un chemin sort du dossier/);
    expect(() => store.restoreSnapshot("2020-01-04")).toThrow(/abîmé : boards\/b1\/cards\/x\.json/);
    expect(() => store.restoreSnapshot("2020-01-05")).toThrow(/abîmé/);
    expect(() => store.restoreSnapshot("2020-01-06")).toThrow(/abîmé/);
    // Nothing touched, not even a snapshot of the current state.
    expect(store.board("Todoom").name).toBe("Todoom");
    expect(store.snapshots().snapshots.every((s) => s.name.startsWith("2020-"))).toBe(true);
  });

  it("takes and restores a snapshot holding files with unexpected names (TOD-216)", () => {
    const odd = ["boards/b1/board (1).json", "boards/b1/cards/c1 (1).json", "boards/b1/archive/c1/x.json"];
    for (const rel of odd) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), "{}");
    }
    const taken = store.takeSnapshot();
    const held = Object.keys(JSON.parse(readFileSync(join(store.snapshotDir, `${taken.name}.json`), "utf8")).files);
    for (const rel of odd) expect(held).not.toContain(rel);
    expect(store.restoreSnapshot(taken.name).skipped).toEqual([]);
    // An older snapshot that holds them is restored, the others left out and said.
    mkdirSync(store.snapshotDir, { recursive: true });
    const files = Object.fromEntries([...odd, ".presence/PC.json"].map((rel) => [rel, "{}"]));
    files["boards/b1/board.json"] = readFileSync(join(dir, "boards", "b1", "board.json"), "utf8");
    writeFileSync(join(store.snapshotDir, "2020-03-01.json"), JSON.stringify({ version: 1, files }));
    const r = store.restoreSnapshot("2020-03-01");
    expect(r.written).toBe(1);
    expect(r.skipped).toEqual([".presence/PC.json", ...[...odd].sort()].sort());
  });

  it("knows the data files a restore may touch, as the app", () => {
    for (const ok of ["settings.json", "boards/b1/board.json", "boards/b1/cards/c1.json", "boards/b1/comments/c1/m1.json", "boards/b1/history/c1/PC-cli.json", "boards/b1/attachments/c1/a1.json"])
      expect(isRestorable(ok), ok).toBe(true);
    for (const no of [".presence/PC.json", "boards/b1/agents/PC-agent.json", "boards/../x.json", "boards/b1/cards/../../x.json", "boards/b1/attachments/c1/a1-photo.png", "boards/b1/board.txt", "lecture/x.json", "x.json"])
      expect(isRestorable(no), no).toBe(false);
  });

  it("removes nothing when a restore is cut short (TOD-150)", () => {
    mkdirSync(store.snapshotDir, { recursive: true });
    writeFileSync(join(store.snapshotDir, "2020-02-01.json"), JSON.stringify({ version: 1, files: { "boards/b1/cards/blocked.json": "{}" } }));
    // A folder where the file goes: its writing fails.
    mkdirSync(join(cardsDir(), "blocked.json"), { recursive: true });
    const before = readdirSync(cardsDir()).sort();
    expect(() => store.restoreSnapshot("2020-02-01")).toThrow();
    expect(readdirSync(cardsDir()).filter((f) => !f.endsWith(".tmp")).sort()).toEqual(before);
    expect(existsSync(join(dir, "boards", "b1", "board.json"))).toBe(true);
  });

  it("is not for a store restricted to one board", () => {
    store.restrictTo("Todoom");
    expect(() => store.snapshots()).toThrow(/Limité à un tableau/);
    expect(() => store.takeSnapshot()).toThrow(/Limité à un tableau/);
    expect(() => store.restoreSnapshot("2026-01-01")).toThrow(/Limité à un tableau/);
  });
});

describe("the archive kept apart (TOD-122)", () => {
  let snaps: string;
  beforeEach(() => {
    snaps = mkdtempSync(join(tmpdir(), "todoom-snaps-"));
    store.snapshotDir = join(snaps, "snapshots");
  });
  afterEach(() => rmSync(snaps, { recursive: true, force: true }));

  const board = () => join(dir, "boards", "b1");
  /** Files a card away as the app does (archive.rs): what follows it, then the card. */
  const fileAway = (id: string) => {
    const cold = join(board(), "archive", id);
    for (const kind of ["comments", "history", "attachments"]) {
      const from = join(board(), kind, id);
      if (!existsSync(from)) continue;
      mkdirSync(join(cold, kind), { recursive: true });
      for (const f of readdirSync(from)) writeFileSync(join(cold, kind, f), readFileSync(join(from, f)));
      rmSync(from, { recursive: true });
    }
    mkdirSync(cold, { recursive: true });
    writeFileSync(join(cold, "card.json"), readFileSync(join(cardsDir(), `${id}.json`)));
    rmSync(join(cardsDir(), `${id}.json`));
  };
  const archivedAway = (title: string) => {
    const card = store.create("Todoom", title);
    store.comment(card.id, `Note de ${title}`);
    store.archive(card.id);
    fileAway(card.id);
    return card;
  };

  it("leaves a card filed away off the board, but lists, shows and finds it as archived", () => {
    const old = archivedAway("Ancienne");
    const b = store.board("Todoom");
    expect(store.cards(b).map((c) => c.id)).not.toContain(old.id);
    expect(store.archivedCards(b).map((c) => c.id)).toEqual([old.id]);
    expect(() => store.card(old.ref!)).toThrow(/introuvable/);
    const found = store.anyCard(old.ref!);
    expect(found).toMatchObject({ cold: true, card: { id: old.id } });
    expect(store.anyCard(old.id).cold).toBe(true);
    const detail = store.detail(found.card, found.board, true);
    expect(detail).toMatchObject({ filedAway: true, archived: true, comments: [{ text: "Note de Ancienne" }] });
    expect(detail.history.length).toBeGreaterThan(0);
    expect(store.search("ancienne", { archived: true }).map((c) => c.id)).toEqual([old.id]);
    expect(store.search("ancienne")).toEqual([]);
  });

  it("counts a link to a card filed away as finished", () => {
    const old = store.create("Todoom", "Prérequis");
    const next = store.create("Todoom", "Suite");
    store.link(next.id, "depends-on", old.id);
    store.archive(old.id);
    fileAway(old.id);
    const detail = store.detail(store.card(next.id).card, store.board("Todoom"));
    expect(detail.links[0]).toMatchObject({ ref: old.ref, finished: true, unblocked: true });
    expect(store.next("Todoom")?.id).toBe(next.id);
  });

  it("restores a card filed away with its comments and history", () => {
    const old = archivedAway("De retour");
    const back = store.restore(old.ref!);
    expect(back).toMatchObject({ id: old.id, archived: false, column: "À faire" });
    expect(existsSync(join(board(), "archive", old.id))).toBe(false);
    expect(store.comments(store.board("Todoom"), old.id).map((c) => c.text)).toEqual(["Note de De retour"]);
    expect(store.card(old.id).card.archivedAt).toBeNull();
  });

  it("deletes for good a card filed away, with all that went with it", () => {
    const old = archivedAway("À jeter");
    expect(store.deleteCard(old.ref!)).toMatchObject({ deleted: old.id, title: "À jeter" });
    expect(existsSync(join(board(), "archive", old.id))).toBe(false);
    expect(() => store.anyCard(old.id)).toThrow(/introuvable/);
  });

  it("keeps the archive in a snapshot, writes it back, and never empties it", () => {
    const kept = archivedAway("Gardée");
    const { name } = store.takeSnapshot();
    const later = archivedAway("Rangée après");
    rmSync(join(board(), "archive", kept.id), { recursive: true });
    store.restoreSnapshot(name);
    expect(existsSync(join(board(), "archive", kept.id, "card.json"))).toBe(true);
    expect(existsSync(join(board(), "archive", kept.id, "comments"))).toBe(true);
    // Filed away after the snapshot: not removed.
    expect(existsSync(join(board(), "archive", later.id, "card.json"))).toBe(true);
  });

  it("restores only Todoom's files of the archive", () => {
    expect(isRestorable("boards/b1/archive/c1/card.json")).toBe(true);
    expect(isRestorable("boards/b1/archive/c1/comments/m1.json")).toBe(true);
    expect(isRestorable("boards/b1/archive/c1/history/PC.json")).toBe(true);
    expect(isRestorable("boards/b1/archive/c1/other.json")).toBe(false);
    expect(isRestorable("boards/b1/archive/../c1/card.json")).toBe(false);
    expect(isRestorable("boards/b1/archive/c1/notes/m1.json")).toBe(false);
  });
});

describe("a board's project sheet (TOD-127)", () => {
  const sheetPath = () => join(dir, "boards", "b1", "info.json");

  it("is empty without a file, with the board's context and repository", () => {
    const sheet = store.boardInfo("todoom");
    expect(sheet).toMatchObject({ board: "Todoom", boardId: "b1", context: "", repo: null, filled: [], updatedAt: null });
    expect(Object.keys(sheet.sections)).toEqual(["identity", "tech", "ci", "security", "quality", "releases", "watch", "decisions", "related"]);
    expect(sheet.sections.tech).toEqual({});
    expect(existsSync(sheetPath())).toBe(false);
  });

  it("writes one section at a time, signed, dated, the rest kept", () => {
    const agent = new Store(dir, { author: { host: "PC", agent: "Claude" }, tool: "mcp" } as never);
    agent.updateBoardInfo("todoom", "security", { checks: { sast: { state: "yes", tool: "CodeQL", where: ".github/workflows/codeql.yml" } } });
    const sheet = agent.updateBoardInfo("todoom", "tech", { languages: ["TypeScript", "Rust"] });
    expect(sheet.filled).toEqual(["tech", "security"]);
    expect(sheet.sections.security).toMatchObject({ checks: { sast: { state: "yes", tool: "CodeQL" } }, filledBy: { host: "PC", agent: "Claude" } });
    const disk = JSON.parse(readFileSync(sheetPath(), "utf8"));
    expect(disk.boardId).toBe("b1");
    expect(disk.updatedAt).toBeTruthy();
    // The board itself is untouched.
    expect(JSON.parse(readFileSync(join(dir, "boards", "b1", "board.json"), "utf8")).updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("takes related boards by name, keeps their ids, shows their names", () => {
    store.createBoard("Kanade");
    const sheet = store.updateBoardInfo("todoom", "related", { boards: [{ board: "kanade", why: "même base Tauri" }] });
    const [related] = sheet.sections.related.boards as { board: string; name: string; why: string }[];
    expect(related).toMatchObject({ name: "Kanade", why: "même base Tauri" });
    expect(related.board).toBe(store.board("Kanade").id);
    expect(() => store.updateBoardInfo("todoom", "related", { boards: [{ board: "todoom" }] })).toThrow(/lui-même/);
    expect(() => store.updateBoardInfo("todoom", "related", { boards: [{ board: "Absent" }] })).toThrow(TodoomError);
  });

  it("refuses what isn't a sheet, and never writes over an unreadable one", () => {
    expect(() => store.updateBoardInfo("todoom", "costs", {})).toThrow(/Section inconnue/);
    expect(() => store.updateBoardInfo("todoom", "security", { checks: { sast: { state: "peut-être" } } })).toThrow(/Fiche refusée.*sections\.security/);
    expect(existsSync(sheetPath())).toBe(false);
    writeFileSync(sheetPath(), "{ abîmé");
    expect(() => store.boardInfo("todoom")).toThrow(/illisible/);
    expect(() => store.updateBoardInfo("todoom", "tech", { languages: ["Rust"] })).toThrow(/illisible/);
    expect(readFileSync(sheetPath(), "utf8")).toBe("{ abîmé");
    // Another board's sheet copied here is not this board's.
    writeFileSync(sheetPath(), JSON.stringify({ boardId: "b2", sections: {} }));
    expect(() => store.boardInfo("todoom")).toThrow(/boardId/);
  });

  it("ends the detailed export, as in the app (TOD-129)", () => {
    store.updateBoardInfo("todoom", "watch", { items: ["Ne pas lancer tauri dev"] });
    expect(store.exportBoard("todoom", { details: true })).toMatch(/Fiche projet[\s\S]*Ne pas lancer tauri dev/);
    expect(store.exportBoard("todoom")).not.toMatch(/Fiche projet/);
    // An unreadable sheet doesn't stop the export.
    writeFileSync(sheetPath(), "{ abîmé");
    expect(store.exportBoard("todoom", { details: true })).not.toMatch(/Fiche projet/);
  });

  it("is put back by a snapshot restore", () => {
    expect(isRestorable("boards/b1/info.json")).toBe(true);
    expect(isRestorable("boards/../info.json")).toBe(false);
  });
});

describe("card templates from the command (TOD-192)", () => {
  const written = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));

  it("creates, uses, changes, renames and deletes one, keeping the other settings", () => {
    store.setSettings({ theme: "light" }, { shared: true });
    store.saveCardTemplate("Revue", { description: "## À lire", checklist: ["Tests"], labels: ["bug", "Absente"], priority: "P1" });
    const card = store.create("Todoom", "Relire", { template: "revue" });
    expect(card).toMatchObject({ title: "Relire", description: "## À lire", labels: ["Bug"], priority: "P1", checklist: [{ text: "Tests", done: false }] });
    expect(store.create("Todoom", "À moi", { template: "Revue", description: "Autre", priority: "P3" })).toMatchObject({ description: "Autre", priority: "P3", labels: ["Bug"] });
    expect(store.createMany("Todoom", [{ title: "Lot", template: "Revue" }])[0].description).toBe("## À lire");

    store.saveCardTemplate("revue", { rename: "Relecture", priority: null });
    expect(written()).toMatchObject({ theme: "light", cardTemplates: [{ name: "Relecture", description: "## À lire", checklist: ["Tests"] }] });
    expect(written().cardTemplates[0].priority).toBeUndefined();
    expect(store.deleteCardTemplate("relecture")).toEqual({ deleted: "Relecture" });
    expect(written()).toMatchObject({ theme: "light", cardTemplates: [] });
    expect(store.card(card.id).card.description).toBe("## À lire");
  });

  it("takes one from a card, and knows the built-in ones", () => {
    const card = store.create("Todoom", "Modèle", { template: "bug", priority: "P2" });
    expect(card).toMatchObject({ labels: ["Bug"], description: expect.stringContaining("## Constat") });
    expect(store.saveCardTemplate("Le mien", { from: card.id, checklist: ["Lire"] })).toMatchObject({ labels: ["Bug"], priority: "P2", checklist: ["Lire"], description: card.description });
    expect(store.cardTemplates().map((x) => x.name)).toEqual(["Le mien", "bug", "feature", "audit"]);
  });

  it("refuses an unknown or taken name, a built-in one, and any change limited to one board", () => {
    expect(() => store.create("Todoom", "X", { template: "Rien" })).toThrow(/introuvable.*bug, feature, audit/);
    expect(store.cards(store.board("Todoom"))).toHaveLength(0);
    expect(() => store.deleteCardTemplate("bug")).toThrow(/d'origine/);
    store.saveCardTemplate("A");
    store.saveCardTemplate("B");
    expect(() => store.saveCardTemplate("A", { rename: "b" })).toThrow(/existe déjà/);
    expect(() => store.saveCardTemplate("C", { description: "x".repeat(100_001) })).toThrow(/trop long/);
    const scoped = new Store(dir);
    scoped.restrictTo("Todoom");
    expect(() => scoped.saveCardTemplate("D")).toThrow(/--board/);
    expect(scoped.create("Todoom", "Y", { template: "A" }).title).toBe("Y");
  });
});

describe("categories of boards from the command (TOD-203)", () => {
  const written = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  const boardFile = (name: string) => JSON.parse(readFileSync(join(dir, "boards", store.board(name).id, "board.json"), "utf8"));

  it("creates one with boards, counts their work left, renames, moves and deletes it, keeping the other settings", () => {
    store.setSettings({ theme: "light" }, { shared: true });
    store.createBoard("Solaris");
    store.createBoard("Luna");
    store.create("Solaris", "Reste à faire");
    expect(store.createCategory("Même appli", { boards: ["Solaris", "Luna"] })).toEqual({
      name: "Même appli",
      // In the sidebar's order: here none of the boards has a place yet, so by name.
      boards: [
        { name: "Luna", key: expect.any(String), workLeft: 0 },
        { name: "Solaris", key: expect.any(String), workLeft: 1 },
      ],
      workLeft: 1,
      allDone: false,
    });
    const id = written().boardCategories[0].id;
    expect(boardFile("Luna").category).toBe(id);
    expect(store.boardDetail("Luna").category).toBe("Même appli");

    store.createCategory("En pause");
    store.updateBoard("Luna", { category: "en pause" });
    expect(store.categories()).toMatchObject({
      categories: [
        { name: "Même appli", boards: [{ name: "Solaris" }] },
        { name: "En pause", boards: [{ name: "Luna" }], workLeft: 0, allDone: true },
      ],
      withoutCategory: [{ name: "Todoom" }],
    });

    store.updateCategory("même", { name: "Solaris & co", after: "En pause" });
    expect(written()).toMatchObject({ theme: "light", boardCategories: [{ name: "En pause" }, { name: "Solaris & co", id }] });

    expect(store.deleteCategory("solaris & co")).toEqual({ deleted: "Solaris & co", boards: ["Solaris"] });
    expect(boardFile("Solaris").category).toBeUndefined();
    expect(store.board("Solaris").name).toBe("Solaris");
    store.updateBoard("Luna", { category: null });
    expect(boardFile("Luna").category).toBeUndefined();
    expect(written().boardCategories.map((c: { name: string }) => c.name)).toEqual(["En pause"]);
  });

  it("refuses a taken or empty name, an unknown category or board, and any change limited to one board", () => {
    store.createCategory("En cours");
    expect(() => store.createCategory("en COURS")).toThrow(/existe déjà/);
    expect(() => store.createCategory("  ")).toThrow(/vide/);
    expect(() => store.createCategory("Autre", { boards: ["Rien"] })).toThrow(/introuvable/);
    expect(written().boardCategories).toHaveLength(1);
    expect(() => store.updateBoard("Todoom", { category: "Rien" })).toThrow(/Catégorie.*introuvable/);
    expect(() => store.updateCategory("En cours", { before: "En cours" })).toThrow(/elle-même/);
    const scoped = new Store(dir);
    scoped.restrictTo("Todoom");
    expect(() => scoped.createCategory("D")).toThrow(/--board/);
    expect(() => scoped.deleteCategory("En cours")).toThrow(/--board/);
  });
});

describe("the backups' state (TOD-259)", () => {
  it("is in the folder's check: the last snapshot a restore would accept, and an alert when the newest wouldn't be", () => {
    const snaps = mkdtempSync(join(tmpdir(), "todoom-snaps-"));
    store.snapshotDir = join(snaps, "snapshots");
    expect(store.checkFolder().backups).toMatchObject({ last: null, stale: true, alert: true });
    const { name } = store.takeSnapshot();
    expect(store.checkFolder().backups).toMatchObject({ last: { name }, problem: null, stale: false, alert: false, attachmentsOutside: 0 });
    writeFileSync(join(store.snapshotDir, "2999-01-01.json"), "{");
    const { backups } = store.checkFolder();
    expect(backups).toMatchObject({ last: { name }, stale: false, alert: true });
    expect(backups.problem).toMatch(/2999-01-01 : .*abîmé/);
    rmSync(snaps, { recursive: true, force: true });
  });
});

describe("the local trash (TOD-260)", () => {
  beforeEach(() => store.localTrashEmpty());
  const agent = () => new Store(dir, { ...store.who, author: { host: store.who.author.host, agent: "Claude" } });

  it("keeps a purged board, attached files included, and puts it back as it was", () => {
    const card = store.create("Todoom", "Avec fichier");
    const file = join(dir, "plan.txt");
    writeFileSync(file, "le plan");
    store.attach(card.id, file);
    rmSync(file);
    store.trashBoard("Todoom");
    const { localTrash } = store.purgeBoard("Todoom", { minAgeMs: 0 });
    expect(existsSync(join(dir, "boards", "b1"))).toBe(false);
    const [entry] = store.localTrashList().entries;
    expect(entry).toMatchObject({ name: localTrash, kind: "board", label: "Tableau « Todoom »", boardId: "b1" });
    expect(store.localTrashRestore(localTrash!)).toMatchObject({ label: "Tableau « Todoom »" });
    const back = readdirSync(join(dir, "boards", "b1", "attachments", card.id)).find((n) => n.endsWith("plan.txt"))!;
    expect(readFileSync(join(dir, "boards", "b1", "attachments", card.id, back), "utf8")).toBe("le plan");
    expect(store.localTrashList().entries).toEqual([]);
  });

  it("gives back a comment and an attachment removed by an agent", () => {
    const card = store.create("Todoom", "x");
    const mine = agent().comment(card.id, "À garder");
    const file = join(dir, "note.txt");
    writeFileSync(file, "note");
    agent().attach(card.id, file);
    rmSync(file);
    const c = agent().deleteComment(card.id, mine.id);
    const a = agent().detach(card.id, "note.txt");
    // Sorted: deleted within the same millisecond, either may come first.
    expect(store.localTrashList().entries.map((e) => [e.kind, e.by.agent]).sort()).toEqual([["attachment", "Claude"], ["comment", "Claude"]]);
    store.localTrashRestore(c.localTrash!);
    store.localTrashRestore(a.localTrash!);
    expect(store.comments(store.board("Todoom"), card.id).map((x) => x.text)).toEqual(["À garder"]);
    expect(store.attachments(card.id).map((x) => x.name)).toEqual(["note.txt"]);
  });

  it("keeps a deleted card with its comments as one deletion, and never writes over a file there again", () => {
    const card = store.create("Todoom", "Jetée");
    store.comment(card.id, "Un mot");
    store.archive(card.id);
    const { localTrash } = store.deleteCard(card.id);
    expect(existsSync(join(cardsDir(), `${card.id}.json`))).toBe(false);
    const [entry] = store.localTrashList().entries;
    expect(entry.kind).toBe("card");
    expect(entry.label).toContain("Jetée");
    writeFileSync(join(cardsDir(), `${card.id}.json`), "{}");
    expect(() => store.localTrashRestore(localTrash!)).toThrow(/existe déjà/);
    expect(readFileSync(join(cardsDir(), `${card.id}.json`), "utf8")).toBe("{}");
    rmSync(join(cardsDir(), `${card.id}.json`));
    expect(store.localTrashRestore(localTrash!).files).toBeGreaterThanOrEqual(2);
    expect(onDisk(card.id).title).toBe("Jetée");
    expect(() => store.localTrashRestore("inconnu")).toThrow(/corbeille locale/);
    store.localTrashEmpty();
  });
});

describe("the number of a card moved to another board (TOD-228)", () => {
  it("is not given to the next card of the board it left", () => {
    store.createBoard("Nyx");
    store.create("Todoom", "Première");
    const last = store.create("Todoom", "Dernière");
    store.moveToBoard(last.id, "Nyx");
    expect(store.create("Todoom", "Suivante").ref).toMatch(/-3$/);
  });
});

describe("the column to take cards from (TOD-229)", () => {
  const withColumns = (columns: object[]) => {
    const path = join(dir, "boards", "b1", "board.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), columns }));
  };

  it("is the one given the role « todo », else the one named « À faire »", () => {
    withColumns([{ id: "bl", name: "Backlog" }, { id: "p", name: "Prêt", role: "todo" }, { id: "r", name: "Recette", role: "review" }]);
    store.create("Todoom", "Plus tard", { column: "Backlog" });
    const ready = store.create("Todoom", "Prête", { column: "Prêt" });
    expect(store.next("Todoom")?.id).toBe(ready.id);
    // No role chosen, no « À faire »: Backlog is not taken for it.
    withColumns([{ id: "bl", name: "Backlog" }, { id: "p", name: "Prêt" }]);
    expect(() => store.next("Todoom")).toThrow(/À faire/);
    withColumns([{ id: "p", name: "À faire", role: "review" }]);
    expect(() => store.next("Todoom")).toThrow(/À faire/);
  });
});
