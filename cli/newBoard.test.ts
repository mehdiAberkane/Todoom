import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";

describe("a board that only has its board.json", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "todoom-newboard-"));
    mkdirSync(join(dir, "boards", "fresh"), { recursive: true });
    const board = { id: "fresh", name: "Neuf", key: "NEU", columns: [{ id: "todo", name: "À faire" }], labels: [] };
    writeFileSync(join(dir, "boards", "fresh", "board.json"), JSON.stringify(board));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("takes its first card", () => {
    const store = new Store(dir, identity("cli"));
    const card = store.create("Neuf", "Première");
    expect(card.ref).toBe("NEU-1");
    expect(store.cards(store.board("Neuf"))).toHaveLength(1);
  });
});
