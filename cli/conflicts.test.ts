// Google Drive conflict copies (TOD-151): one set of files, read by the app and by the command.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { card, files } from "../src/lib/conflicts.fixtures";
import { parse } from "../src/lib/loadFolder";
import { Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));

let dir: string;
let store: Store;
const at = (rel: string) => join(dir, ...rel.split("/"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-conflicts-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(at(rel), ".."), { recursive: true });
    writeFileSync(at(rel), content);
  }
  store = new Store(dir, { author: { host: "PC" }, tool: "cli" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("conflict copies (TOD-151)", () => {
  it("give the card updated last, and nothing from a file that isn't that card", () => {
    expect(store.cards(store.board("Alpha")).map((c) => c.title)).toEqual(["La plus récente"]);
    expect(store.cards(store.board("Beta"))).toEqual([]);
    expect(store.card("c1").card.title).toBe("La plus récente");
    expect(store.card("ALP-1").card.title).toBe("La plus récente");
  });

  it("are merged by the command's next write: the main file holds it, the copy is put away", () => {
    store.move("c1", "En cours");
    expect(JSON.parse(readFileSync(at("boards/a/cards/c1.json"), "utf8"))).toMatchObject({ title: "La plus récente", columnId: "doing" });
    expect(existsSync(at("boards/a/cards/c1 (1).json"))).toBe(false);
    expect(readdirSync(at("boards/a/conflicts"))).toHaveLength(1);
  });

  it("say when two cards share a number: the oldest keeps it", () => {
    writeFileSync(at("boards/a/cards/c2.json"), card("c2", "a", "Plus jeune", "2026-01-04T00:00:00.000Z", { createdAt: "2026-02-01T00:00:00.000Z" }));
    const { card: found, board: of } = store.card("ALP-1");
    expect(found.id).toBe("c1");
    expect((store.detail(found, of) as { warning?: string }).warning).toMatch(/ALP-1 porté aussi par c2/);
  });

  it("let a card without a date be written", () => {
    writeFileSync(at("boards/b/cards/c3.json"), card("c3", "b", "Sans date", undefined));
    store.move("c3", "En cours");
    expect(JSON.parse(readFileSync(at("boards/b/cards/c3.json"), "utf8")).columnId).toBe("doing");
  });
});

describe("conflict copies of board.json, info.json and settings.json (TOD-227)", () => {
  const newer = (columns: string[]) => {
    const board = JSON.parse(readFileSync(at("boards/a/board.json"), "utf8"));
    return JSON.stringify({ ...board, columns: columns.map((name, i) => ({ id: `k${i}`, name })), updatedAt: "2099-01-01T00:00:00.000Z" });
  };
  const appColumns = () => {
    const all = [...walk(dir)].filter((rel) => !rel.includes("/conflicts/") && !rel.startsWith("conflicts/"));
    return parse(all.map((path) => ({ path, content: readFileSync(at(path), "utf8") }))).boards.find((b) => b.id === "a")!.columns.map((c) => c.name);
  };
  function* walk(root: string, rel = ""): Generator<string> {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) yield* walk(root, r);
      else if (e.name.endsWith(".json")) yield r;
    }
  }

  it("show the same columns in the app and the command, the copy being newer", () => {
    writeFileSync(at("boards/a/board (1).json"), newer(["Idées", "Fait"]));
    expect(store.board("Alpha").columns.map((c) => c.name)).toEqual(["Idées", "Fait"]);
    expect(appColumns()).toEqual(["Idées", "Fait"]);
  });

  it("are merged into board.json and put away by the repair, with the sheet's and the settings'", () => {
    writeFileSync(at("boards/a/board (1).json"), newer(["Idées", "Fait"]));
    writeFileSync(at("settings.json"), JSON.stringify({ updatedAt: "2026-01-01T00:00:00.000Z", language: "fr" }));
    writeFileSync(at("settings (1).json"), JSON.stringify({ updatedAt: "2026-02-01T00:00:00.000Z", language: "en" }));
    expect(store.checkFolder().findings.map((f) => ("path" in f ? f.path : ""))).toEqual(expect.arrayContaining(["boards/a/board.json", "settings.json"]));
    const { repaired } = store.repairFolder();
    expect(repaired).toEqual(expect.arrayContaining(["boards/a/board.json", "settings.json"]));
    expect(JSON.parse(readFileSync(at("boards/a/board.json"), "utf8")).columns.map((c: { name: string }) => c.name)).toEqual(["Idées", "Fait"]);
    expect(JSON.parse(readFileSync(at("settings.json"), "utf8")).language).toBe("en");
    expect(existsSync(at("boards/a/board (1).json")) || existsSync(at("settings (1).json"))).toBe(false);
    expect(readdirSync(at("boards/a/conflicts")).some((n) => n.startsWith("board (1) "))).toBe(true);
    expect(readdirSync(at("conflicts")).some((n) => n.startsWith("settings (1) "))).toBe(true);
    expect(appColumns()).toEqual(["Idées", "Fait"]);
    expect(store.checkFolder().findings.filter((f) => f.kind === "conflict" || f.kind === "copy")).toEqual([]);
  });

  it("a command's write to the board starts from the newer copy, and wins", () => {
    writeFileSync(at("boards/a/board (1).json"), newer(["Idées", "Fait"]));
    store.updateBoard("Alpha", { name: "Alpha 2" });
    const main = JSON.parse(readFileSync(at("boards/a/board.json"), "utf8"));
    expect(main.columns.map((c: { name: string }) => c.name)).toEqual(["Idées", "Fait"]);
    expect(appColumns()).toEqual(["Idées", "Fait"]);
    expect(store.board("Alpha 2").name).toBe("Alpha 2");
  });
});
