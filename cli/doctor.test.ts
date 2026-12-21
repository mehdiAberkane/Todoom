import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";
import { VERSION } from "./version";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
const at = "2026-01-01T00:00:00.000Z";
let dir: string;
let store: Store;
const path = (...parts: string[]) => join(dir, "boards", "b", ...parts);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-doctor-"));
  mkdirSync(path("cards"), { recursive: true });
  const columns = [{ id: "todo", name: "À faire" }, { id: "agent", name: "Agent" }, { id: "failed", name: "Echec" }];
  writeFileSync(path("board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], createdAt: at, updatedAt: at }));
  process.env.TODOOM_SNAPSHOT_DIR = join(dir, "snapshots-of-this-computer");
  store = new Store(dir, identity("cli"), { dir });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("todoom doctor (TOD-162)", () => {
  it("says when this computer's app is newer than the command (TOD-263)", () => {
    expect(store.appAhead("0.34.0")).toBeNull();
    mkdirSync(join(dir, ".presence"));
    writeFileSync(join(dir, ".presence", `${hostname().replace(/[^\w-]/g, "_")}.json`), JSON.stringify({ host: hostname(), at, version: "999.0.0" }));
    expect(store.appAhead("0.34.0")).toBe("999.0.0");
    expect(store.appAhead("999.0.0")).toBeNull();
    expect(store.checkFolder().command).toEqual({ version: VERSION, outdated: true, app: "999.0.0" });
  });

  it("reports without changing, then merges copies and removes old temporaries after a snapshot", () => {
    const made = store.create("Todoom", "Une");
    const copy = { ...store.card(made.id).card, title: "Plus récente", updatedAt: new Date(Date.now() + 60_000).toISOString() };
    writeFileSync(path("cards", `${made.id} (1).json`), JSON.stringify(copy));
    writeFileSync(path("cards", "casse.json"), "{coupé");
    writeFileSync(path("cards", "x.json.1.tmp"), "reste");
    utimesSync(path("cards", "x.json.1.tmp"), new Date(0), new Date(0));
    mkdirSync(path("comments", "personne"), { recursive: true });

    const report = store.checkFolder();
    expect(report.findings.map((f) => f.kind).sort()).toEqual(["conflict", "ignored", "orphan", "tmp"]);
    expect(existsSync(path("cards", `${made.id} (1).json`))).toBe(true);
    // The folder as the app loads it (TOD-262).
    expect(report.load).toMatchObject({ underBound: true, mostDone: [] });
    expect(report.load.files).toBeGreaterThan(1);
    expect(report.load.boards[0]).toMatchObject({ board: "Todoom" });
    expect(report.load.bytes).toBe(report.load.boards.reduce((n, b) => n + b.bytes, 0));
    for (const ms of [report.load.listingMs, report.load.readMs, report.load.parseMs]) expect(ms).toBeGreaterThanOrEqual(0);

    const repaired = store.repairFolder();
    expect(repaired.snapshot).toBeTruthy();
    expect(repaired.left.map((f) => f.kind).sort()).toEqual(["ignored", "orphan"]);
    expect(store.card(made.id).card.title).toBe("Plus récente");
    expect(readdirSync(path("conflicts"))).toHaveLength(1);
    expect(existsSync(path("cards", "casse.json"))).toBe(true);
  });

  it("removes only the temporary files Todoom makes, never an attachment or a file of the user's (TOD-234)", () => {
    const made = store.create("Todoom", "Une");
    const old = (...parts: string[]) => {
      const file = join(dir, ...parts);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "reste");
      utimesSync(file, new Date(0), new Date(0));
      return file;
    };
    const kept = [
      old("boards", "b", "attachments", made.id, "x-export.tmp"),
      old("boards", "b", "attachments", made.id, "x-export.json.tmp"),
      old("boards", "b", "archive", "froide", "attachments", "x-export.tmp"),
      old("lecture", "notes.tmp"),
      old("lecture", "notes.json.tmp"),
      old("boîte de réception", "idée.tmp"),
      old("à moi.tmp"),
      old("boards", "b", "cards", "mes notes.tmp"),
    ];
    const removed = [
      old("settings.json.tmp"),
      old("boards", "b", "board.json.12.tmp"),
      old("boards", "b", "cards", "c1.json.12.0a1b2c3d.tmp"),
      old("boards", "b", "cards", "c1.tmp"),
      old("boards", "b", "comments", "c1", "m1.json.tmp"),
      old("boards", "b", "archive", "froide", "comments", "m1.json.tmp"),
      old("boards", "b", "archive", "froide", "card.json.tmp"),
    ];
    expect(store.checkFolder().findings.filter((f) => f.kind === "tmp")).toHaveLength(removed.length);
    store.repairFolder();
    expect(kept.filter((f) => !existsSync(f))).toEqual([]);
    expect(removed.filter((f) => existsSync(f))).toEqual([]);
  });

  it("unsticks a card left in « Agent », and refuses one that is not stuck", () => {
    const made = store.create("Todoom", "Bloquée", { column: "Agent" });
    store.claim(made.id);
    expect(store.unstick(made.id)).toMatchObject({ column: "Echec", claimedBy: null });
    expect(() => store.unstick(made.id)).toThrow(/rien à débloquer/);
  });
});
