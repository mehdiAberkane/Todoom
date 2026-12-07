// Partial writes and edge cases of the command and the MCP server (TOD-156).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardProblem, LIMITS } from "../src/lib/validate";
import { Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));

let dir: string;
let store: Store;
const at = (...parts: string[]) => join(dir, "boards", ...parts);
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const board = (id: string, name: string, key: string, columns = ["À faire", "Terminé"], more: object = {}) => {
  mkdirSync(at(id, "cards"), { recursive: true });
  writeFileSync(at(id, "board.json"), JSON.stringify({ id, name, key, columns: columns.map((n, i) => ({ id: `${id}-${i}`, name: n })), labels: [], ...more }));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-partial-"));
  board("a", "Alpha", "ALP");
  board("b", "Beta", "BET");
  store = new Store(dir, { author: { host: "PC" }, tool: "cli" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what a reader would refuse is not written", () => {
  it("refuses a comment too long to be shown", () => {
    const card = store.create("Alpha", "Carte");
    expect(() => store.comment(card.id, "x".repeat(LIMITS.text + 1))).toThrow(/Commentaire/);
    expect(existsSync(at("a", "comments", card.id))).toBe(false);
  });

  it("limits the fields that had none", () => {
    const base = { id: "c", claimedBy: { host: "h", at: "t" } };
    expect(cardProblem(base)).toBeNull();
    expect(cardProblem({ ...base, claimedBy: { host: "h".repeat(201), at: "t" } })).toMatchObject({ code: "too_long", field: "claimedBy" });
    expect(cardProblem({ ...base, mergeRequest: { url: "u".repeat(2001), state: "open" } })).toMatchObject({ code: "too_long", field: "mergeRequest" });
  });

  it("leaves no temporary file behind, even when the write fails", () => {
    const card = store.create("Alpha", "Carte");
    rmSync(at("a", "cards", `${card.id}.json`));
    mkdirSync(at("a", "cards", `${card.id}.json`));
    expect(() => store.update(card.id, { title: "Autre" })).toThrow();
    expect(readdirSync(at("a", "cards")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("a move between boards cut short", () => {
  const cut = () => {
    const card = store.create("Alpha", "Carte");
    store.comment(card.id, "Suivi");
    const saved = json(at("a", "cards", `${card.id}.json`));
    // As left by a crash after the new card was written: both boards have it, the comments didn't follow.
    writeFileSync(at("b", "cards", `${card.id}.json`), JSON.stringify({ ...saved, boardId: "b", columnId: "b-0", number: 7, updatedAt: "2999-01-01T00:00:00.000Z" }));
    return card.id;
  };

  it.each(["by its id", "by its old short id"])("is finished when asked again %s", (how) => {
    const id = cut();
    const moved = store.moveToBoard(how === "by its id" ? id : "ALP-1", "Beta");
    expect(moved).toMatchObject({ ref: "BET-7", board: "Beta" });
    expect(existsSync(at("a", "cards", `${id}.json`))).toBe(false);
    expect(existsSync(at("a", "comments", id))).toBe(false);
    expect(store.comments(store.board("Beta"), id).map((c) => c.text)).toEqual(["Suivi"]);
  });

  it("keeps what was changed on the old board since", () => {
    const id = cut();
    const path = at("a", "cards", `${id}.json`);
    writeFileSync(path, JSON.stringify({ ...json(path), title: "Retouchée", updatedAt: "2999-06-01T00:00:00.000Z" }));
    expect(store.moveToBoard("ALP-1", "Beta")).toMatchObject({ title: "Retouchée", ref: "BET-7" });
  });

  it("still refuses another card with the same id", () => {
    const card = store.create("Alpha", "Carte");
    writeFileSync(at("b", "cards", `${card.id}.json`), JSON.stringify({ ...json(at("a", "cards", `${card.id}.json`)), boardId: "b", createdAt: "2000-01-01T00:00:00.000Z" }));
    expect(() => store.moveToBoard("ALP-1", "Beta")).toThrow(/déjà une carte/);
  });
});

describe("an unreadable history", () => {
  it("refuses the change before writing the card", () => {
    const card = store.create("Alpha", "Carte");
    const folder = at("a", "history", card.id);
    writeFileSync(join(folder, readdirSync(folder)[0]), "{ coupé");
    expect(() => store.update(card.id, { title: "Autre" })).toThrow(/Rien n'est changé/);
    expect(() => store.moveToBoard(card.id, "Beta")).toThrow(/Rien n'est changé/);
    expect(json(at("a", "cards", `${card.id}.json`)).title).toBe("Carte");
  });
});

describe("names and the next card", () => {
  it("prefers the board in use to one of the same name in the trash, which restore still finds", () => {
    board("old", "Alpha", "OLD", ["À faire"], { archivedAt: "2026-01-01T00:00:00.000Z" });
    expect(store.board("Alpha").id).toBe("a");
    expect(store.board("alph").id).toBe("a");
    expect(store.board("Alpha", true).id).toBe("old");
  });

  it("never takes the start of a live name over the full name of a trashed board", () => {
    board("g", "Gamma", "GAM", ["À faire"], { archivedAt: "2026-01-01T00:00:00.000Z" });
    board("g2", "Gamma 2", "GA2");
    expect(store.board("Gamma").id).toBe("g");
  });

  it("sees a dependency on a board the store is not limited to", () => {
    const first = store.create("Beta", "D'abord");
    const then = store.create("Alpha", "Ensuite");
    store.link(then.id, "depends-on", first.id);
    const limited = new Store(dir, { author: { host: "PC" }, tool: "mcp" });
    limited.restrictTo("Alpha");
    expect(limited.next("Alpha")).toBeNull();
    store.move(first.id, "Terminé");
    expect(limited.next("Alpha")?.title).toBe("Ensuite");
  });

  it("says so when there is no « À faire » column", () => {
    board("n", "Notes", "NOT", ["Idées"]);
    store.create("Notes", "Idée");
    expect(() => store.next("Notes")).toThrow(/pas de colonne « À faire »/);
    expect(store.next("Notes", { column: "idées" })?.title).toBe("Idée");
  });
});
