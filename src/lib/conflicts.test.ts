// Google Drive conflict copies (TOD-151), as the app reads them: the same files as cli/conflicts.test.ts.
import { describe, expect, it } from "vitest";
import { conflictDestination, isConflictCopy } from "./conflicts";
import { files } from "./conflicts.fixtures";
import { parse } from "./store";

const read = () => parse(Object.entries(files).map(([path, content]) => ({ path, content })));

describe("conflict copies (TOD-151)", () => {
  it("give the card updated last, like the command", () => {
    const data = read();
    expect(data.cards.a.map((c) => c.title)).toEqual(["La plus récente"]);
    expect(data.cards.b).toEqual([]);
  });

  it("list the files that are not that card among the ignored ones, and the copy to put away", () => {
    const data = read();
    expect(data.issues.map((i) => i.path).sort()).toEqual(["boards/a/cards/nimporte.json", "boards/b/cards/c1.json"]);
    expect(data.conflicts).toEqual([{ main: "boards/a/cards/c1.json", content: files["boards/a/cards/c1 (1).json"], copies: ["boards/a/cards/c1 (1).json"] }]);
    expect(isConflictCopy("boards/a/cards/c1 (1).json")).toBe(true);
    for (const no of ["boards/a/cards/c1.json", "boards/a/board.json", "boards/a/cards/../c1 (1).json", "boards/a/cards/c 1 (1).json"]) expect(isConflictCopy(no), no).toBe(false);
  });
});

describe("conflict copies of board.json, info.json and settings.json (TOD-227)", () => {
  const board = (updatedAt: string, column: string) => JSON.stringify({ id: "b1", name: "Tableau", columns: [{ id: column, name: column }], labels: [], updatedAt });
  const info = (updatedAt: string, provider: string) => JSON.stringify({ boardId: "b1", updatedAt, sections: { ci: { provider } } });
  const settings = (updatedAt: string, language: string) => JSON.stringify({ updatedAt, language });
  const load = (all: Record<string, string>) => parse(Object.entries(all).map(([path, content]) => ({ path, content })));

  it("show the newest copy, and ask for it to be written in the main file and the copy put away", () => {
    const data = load({
      "boards/b1/board.json": board("2026-12-01T10:00:00.000Z", "ancienne"),
      "boards/b1/board (1).json": board("2026-12-02T10:00:00.000Z", "nouvelle"),
      "boards/b1/info.json": info("2026-12-02T10:00:00.000Z", "GitHub Actions"),
      "boards/b1/info (1).json": info("2026-12-01T10:00:00.000Z", "GitLab CI"),
      "settings.json": settings("2026-12-01T10:00:00.000Z", "fr"),
      "settings (2).json": settings("2026-12-03T10:00:00.000Z", "en"),
    });
    expect(data.boards[0].columns.map((c) => c.name)).toEqual(["nouvelle"]);
    expect(data.info.b1.sections.ci?.provider).toBe("GitHub Actions");
    expect(data.settings.language).toBe("en");
    expect(data.issues).toEqual([]);
    expect(data.conflicts).toEqual(
      expect.arrayContaining([
        { main: "boards/b1/board.json", content: board("2026-12-02T10:00:00.000Z", "nouvelle"), copies: ["boards/b1/board (1).json"] },
        { main: "boards/b1/info.json", content: null, copies: ["boards/b1/info (1).json"] },
        { main: "settings.json", content: settings("2026-12-03T10:00:00.000Z", "en"), copies: ["settings (2).json"] },
      ]),
    );
    expect(data.conflicts).toHaveLength(3);
  });

  it("with the same date, keep the main file; with no main file, the copy becomes it", () => {
    const same = load({ "boards/b1/board.json": board("1", "principale"), "boards/b1/board (1).json": board("1", "copie") });
    expect(same.boards[0].columns.map((c) => c.name)).toEqual(["principale"]);
    expect(same.conflicts).toEqual([{ main: "boards/b1/board.json", content: null, copies: ["boards/b1/board (1).json"] }]);
    const alone = load({ "boards/b1/board (1).json": board("1", "copie") });
    expect(alone.conflicts).toEqual([{ main: "boards/b1/board.json", content: board("1", "copie"), copies: ["boards/b1/board (1).json"] }]);
  });

  it("go to their board's conflicts/ folder, or to conflicts/ at the root for the settings", () => {
    expect(conflictDestination("boards/b1/board (1).json", 7)).toBe("boards/b1/conflicts/board (1) 7.json");
    expect(conflictDestination("boards/b1/info (12).json", 7)).toBe("boards/b1/conflicts/info (12) 7.json");
    expect(conflictDestination("boards/b1/cards/c1 (1).json", 7)).toBe("boards/b1/conflicts/c1 (1) 7.json");
    expect(conflictDestination("settings (1).json", 7)).toBe("conflicts/settings (1) 7.json");
    for (const no of ["settings.json", "boards/b1/other (1).json", "boards/../board (1).json", "boards/b1/comments/c1/x (1).json", "notes (1).json"]) expect(conflictDestination(no, 7), no).toBeNull();
  });
});
