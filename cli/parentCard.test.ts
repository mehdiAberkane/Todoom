import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-parent-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  const columns = [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé" }, { id: "gone", name: "Abandonné" }];
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], createdAt: at, updatedAt: at }));
  store = new Store(dir, identity("cli"), { dir });
  store.createMany("Todoom", [{ title: "Épique" }, { title: "Ailleurs" }]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a parent card (TOD-266)", () => {
  it("takes its parts at creation or by a link, counts them, and filters on them", () => {
    const one = store.create("Todoom", "Une", { parent: "TOD-1" });
    store.create("Todoom", "Deux", { parent: "TOD-1" });
    store.create("Todoom", "Trois", { parent: "TOD-1" });
    store.link("TOD-1", "has-part", "TOD-2");
    expect(one.ref).toBe("TOD-3");
    store.move("TOD-3", "Terminé");
    store.move("TOD-5", "Abandonné");

    const parent = store.detail(store.card("TOD-1").card, store.board("Todoom"));
    expect(parent.parts).toEqual({ done: 1, total: 3 });
    expect(parent.links.filter((l) => l.type === "hasPart").length).toBe(4);
    expect(store.detail(store.card("TOD-3").card, store.board("Todoom")).links).toMatchObject([{ type: "partOf", ref: "TOD-1" }]);

    const group = store.inGroupOf("TOD-1");
    expect(store.cards(store.board("Todoom")).filter(group).map((c) => c.title).sort()).toEqual(["Ailleurs", "Deux", "Trois", "Une", "Épique"].sort());
    store.unlink("TOD-1", "TOD-2");
    expect(store.cards(store.board("Todoom")).filter(store.inGroupOf("TOD-1")).length).toBe(4);
  });

  it("refuses a link that would make a card part of itself, and a missing parent creates nothing", () => {
    store.create("Todoom", "Une", { parent: "TOD-1" });
    store.link("TOD-2", "part-of", "TOD-3");
    expect(() => store.link("TOD-1", "part-of", "TOD-2")).toThrow(/feraient partie/);
    expect(() => store.linkMany([{ card: "TOD-2", type: "hasPart", other: "TOD-1" }])).toThrow(/feraient partie/);
    expect(() => store.create("Todoom", "Orpheline", { parent: "TOD-99" })).toThrow();
    expect(store.cards(store.board("Todoom")).map((c) => c.title)).not.toContain("Orpheline");
  });
});
