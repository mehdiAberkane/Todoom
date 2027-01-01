// Boards, settings, snapshots, archive and trash; store.test.ts has the cards.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardProblem } from "../src/lib/validate";
import { toISODate } from "../src/lib/utils";
import { defaultSnapshotDir, isRestorable, Store, TodoomError } from "./store";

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
    // A millisecond between the steps: two events at the same time have no set order.
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const a = store.create("Todoom", "Une");
    vi.setSystemTime(start + 1);
    store.move(a.id, "En cours");
    vi.setSystemTime(start + 2);
    store.comment(a.id, "Fait.");
    vi.useRealTimers();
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
    const redone = store.create("Todoom", "Refaite");
    store.claim(redone.id);
    store.move(redone.id, "A verifier");
    store.move(redone.id, "En cours");
    store.release(redone.id);
    store.move(redone.id, "Terminé");
    const m = store.metrics("Todoom");
    expect(m.byColumn).toEqual([
      { column: "À faire", cards: 1 },
      { column: "En cours", cards: 0 },
      { column: "A verifier", cards: 0 },
      { column: "Terminé", cards: 2 },
    ]);
    expect(m).toMatchObject({ board: "Todoom", open: 1, overdue: 1, review: { cards: 1, sentBack: 1, percent: 100 }, claims: { ended: 1, medianHours: 0, byAuthor: [{ ended: 1 }] }, sentBackByLabel: [] });
    expect(m.finishedPerWeek).toHaveLength(8);
    expect(m.finishedPerWeek.reduce((n, w) => n + w.count, 0)).toBe(2);
    expect(m.cycleTime).toMatchObject({ finished: 2, meanDays: 0, medianDays: 0 });
    expect(m.oldestOpen.map((o) => o.title)).toEqual(["En retard"]);
    const all = store.allMetrics();
    expect(all.total).toMatchObject({ open: 1, overdue: 1, review: { sentBack: 1 }, claims: { ended: 1 } });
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
      "reviewNotifications.pluginTopics": false,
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

  it("makes a board from GitHub issues (gh issue list --json), with labels, comments, the issue links and the repository (TOD-265)", () => {
    const issues = [
      { number: 7, title: "Plantage au démarrage", body: "Ça plante.", state: "OPEN", stateReason: "", url: "https://github.com/o/app/issues/7", labels: [{ name: "bug", color: "d73a4a" }, { name: "in progress", color: "000000" }], comments: [{ author: { login: "alice" }, body: "Je regarde", createdAt: "2026-12-01T10:00:00Z" }] },
      { number: 8, title: "Idée", body: "", state: "CLOSED", stateReason: "NOT_PLANNED", url: "https://github.com/o/app/issues/8", labels: [], comments: [] },
      { number: 9, title: "Fait", body: "", state: "CLOSED", stateReason: "COMPLETED", url: "https://github.com/o/app/issues/9", labels: [{ name: "bug", color: "d73a4a" }], comments: [] },
    ];
    const result = store.importBoard(file("app.json", JSON.stringify(issues)));
    expect(result.imported).toEqual({ source: "github", cards: 3, comments: 1 });
    const board = store.board("app");
    expect(board.repo).toBe("https://github.com/o/app");
    expect(board.labels.map((l) => [l.name, l.color])).toEqual([["bug", "#d73a4a"]]);
    const cards = store.cards(board);
    const one = cards.find((c) => c.title === "Plantage au démarrage")!;
    const column = (title: string) => board.columns.find((c) => c.id === cards.find((x) => x.title === title)!.columnId)!.name;
    expect([column("Plantage au démarrage"), column("Idée"), column("Fait")]).toEqual(["En cours", "Abandonné", "Terminé"]);
    expect(one.description).toBe("Ça plante.\n\n—\n#7 : https://github.com/o/app/issues/7");
    expect(store.comments(board, one.id)[0]).toMatchObject({ createdAt: "2026-12-01T10:00:00.000Z", text: "**alice** (GitHub) :\n\nJe regarde" });
    for (const c of cards) expect(cardProblem(onDiskIn(board.id, c.id))).toBeNull();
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
    const saved = JSON.parse(gunzipSync(readFileSync(join(store.snapshotDir, `${name}.json.gz`))).toString());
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
    const held = Object.keys(JSON.parse(gunzipSync(readFileSync(join(store.snapshotDir, `${taken.name}.json.gz`))).toString()).files);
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
