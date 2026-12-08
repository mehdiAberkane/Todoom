import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";

describe("a board.json without a name", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "todoom-untitled-"));
    mkdirSync(join(dir, "boards", "nameless"), { recursive: true });
    writeFileSync(join(dir, "boards", "nameless", "board.json"), JSON.stringify({ id: "nameless" }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is listed, sorted and found as « Sans nom », without a crash", () => {
    const store = new Store(dir, identity("cli"));
    store.createBoard("Autre");
    expect(store.boards().map((b) => b.name)).toEqual(["Autre", "Sans nom"]);
    expect(store.board("sans").id).toBe("nameless");
    expect(() => store.board("inconnu")).toThrow(/Sans nom/);
  });
});
