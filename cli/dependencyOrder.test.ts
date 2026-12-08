import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-order-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }));
  store = new Store(dir, identity("cli"), { dir });
  store.createMany("Todoom", [{ title: "Attendue" }, { title: "Autre" }, { title: "Dépendante" }]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const titles = () => store.cards(store.board("Todoom")).map((c) => c.title);

describe("the command keeps a card below the one it waits on (TOD-172)", () => {
  it("lists and takes in that order, says why a move stopped short, and gives the place back with the link", () => {
    store.move("TOD-3", "À faire", "top");
    store.link("TOD-3", "dependsOn", "TOD-1");
    expect(titles()).toEqual(["Attendue", "Dépendante", "Autre"]);
    expect(store.next("Todoom")?.title).toBe("Attendue");
    store.unlink("TOD-3", "TOD-1");
    expect(titles()).toEqual(["Dépendante", "Attendue", "Autre"]);

    store.link("TOD-3", "dependsOn", "TOD-1");
    const placed = store.place("TOD-3", "before", "TOD-1");
    expect(placed.note).toBe("TOD-3 dépend de TOD-1 : elle reste en dessous.");
    expect(titles()).toEqual(["Attendue", "Dépendante", "Autre"]);
    expect(store.move("TOD-3", "À faire", "top").note).toContain("TOD-1");
    expect(store.place("TOD-2", "before", "TOD-1").note).toBeUndefined();
    expect(titles()).toEqual(["Autre", "Attendue", "Dépendante"]);
  });
});
