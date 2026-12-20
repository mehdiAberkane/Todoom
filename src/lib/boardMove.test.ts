// A card moved to another board by the app (TOD-223): its files move as they are on disk.
import { describe, expect, it } from "vitest";
import { moveToBoardInMap } from "./coldStorage";
import { droppedWithMove, halfMoves, overlay, parse, type PendingOp } from "./store";

const card = (boardId: string, updatedAt: string, title = "Carte") => JSON.stringify({ id: "c1", boardId, columnId: "todo", title, order: 0, updatedAt });
const board = (id: string) => JSON.stringify({ id, name: id.toUpperCase(), columns: [{ id: "todo", name: "À faire" }], labels: [], updatedAt: "1" });

describe("a card moved to another board (TOD-223)", () => {
  it("takes along a comment added in its old folder while the move waited in the queue", () => {
    const folder: Record<string, string> = {
      "boards/a/cards/c1.json": card("a", "2"),
      "boards/a/comments/c1/m1.json": "{}",
      "boards/a/history/c1/PC.json": '{"events":[]}',
      "boards/a/attachments/c1/f1.json": "{}",
    };
    // An agent comments before the queue gets to the move: the app never had it in memory.
    folder["boards/a/comments/c1/m2.json"] = '{"id":"m2"}';
    expect(moveToBoardInMap(folder, "a", "b", "c1", card("b", "3"), "2")).toBeNull();
    expect(Object.keys(folder).sort()).toEqual([
      "boards/b/attachments/c1/f1.json",
      "boards/b/cards/c1.json",
      "boards/b/comments/c1/m1.json",
      "boards/b/comments/c1/m2.json",
      "boards/b/history/c1/PC.json",
    ]);
    expect(folder["boards/b/comments/c1/m2.json"]).toBe('{"id":"m2"}');
  });

  it("moves nothing when the card changed meanwhile, and gives it back", () => {
    const folder: Record<string, string> = { "boards/a/cards/c1.json": card("a", "5"), "boards/a/comments/c1/m1.json": "{}" };
    const before = { ...folder };
    expect(moveToBoardInMap(folder, "a", "b", "c1", card("b", "3"), "2")).toBe(before["boards/a/cards/c1.json"]);
    expect(folder).toEqual(before);
  });

  it("is finished by doing it again, and refused when the card is nowhere", () => {
    const folder: Record<string, string> = { "boards/b/cards/c1.json": card("b", "3"), "boards/a/history/c1/PC.json": "{}" };
    expect(moveToBoardInMap(folder, "a", "b", "c1", card("b", "3"), "2")).toBeNull();
    expect(Object.keys(folder).sort()).toEqual(["boards/b/cards/c1.json", "boards/b/history/c1/PC.json"]);
    expect(() => moveToBoardInMap({}, "a", "b", "c1", card("b", "3"), "2")).toThrow(/introuvable/);
  });

  it("shows on its new board, with what follows it, while the move waits in the queue", () => {
    const disk = [
      { path: "boards/a/cards/c1.json", content: card("a", "2") },
      { path: "boards/a/comments/c1/m1.json", content: "{}" },
      { path: "boards/a/cards/c2.json", content: "autre" },
    ];
    const op: PendingOp = { kind: "relocate", from: "a", to: "b", cardId: "c1", content: card("b", "3"), expected: "2", title: "Carte", boardName: "A" };
    const shown = Object.fromEntries(overlay(disk, new Map([["boards/a/archive/c1/to-b", op]])).map((f) => [f.path, f.content]));
    expect(shown).toEqual({ "boards/a/cards/c2.json": "autre", "boards/b/cards/c1.json": card("b", "3"), "boards/b/comments/c1/m1.json": "{}" });
  });
});

describe("a card on two boards: a move cut short (TOD-223)", () => {
  const files = [
    { path: "boards/a/board.json", content: board("a") },
    { path: "boards/b/board.json", content: board("b") },
    { path: "boards/a/cards/c1.json", content: card("a", "2026-12-01T00:00:00.000Z", "Ancienne") },
    { path: "boards/b/cards/c1.json", content: card("b", "2026-12-02T00:00:00.000Z", "Déplacée") },
  ];

  it("is said: the newest is shown, the other is among the ignored files", () => {
    const data = parse(files);
    expect(data.cards.b.map((c) => c.title)).toEqual(["Déplacée"]);
    expect(data.cards.a).toEqual([]);
    expect(data.issues).toEqual([{ path: "boards/a/cards/c1.json", reason: { code: "two_boards", field: "b" } }]);
  });

  it("is finished by the app once it is old enough not to be a move still under way", () => {
    const { issues } = parse(files);
    const later = Date.parse("2026-12-02T00:05:00.000Z");
    const ops = halfMoves(issues, files, new Map(), later);
    expect(ops).toEqual([
      ["boards/a/archive/c1/to-b", { kind: "relocate", from: "a", to: "b", cardId: "c1", content: files[3].content, expected: "2026-12-01T00:00:00.000Z", title: "Déplacée", boardName: "a" }],
    ]);
    // Seconds old: perhaps another computer still moving it.
    expect(halfMoves(issues, files, new Map(), Date.parse("2026-12-02T00:00:10.000Z"))).toEqual([]);
    // Already queued: not twice.
    expect(halfMoves(issues, files, new Map(ops), later)).toEqual([]);
  });
});

describe("a move given up, the card changed meanwhile (TOD-223)", () => {
  it("drops the history event queued for the board the card didn't reach, and only that", () => {
    const queue = new Map<string, PendingOp>([
      ["boards/a/history/c1/PC.json", { kind: "write", content: "{}", append: true }],
      ["boards/a/history/c2/PC.json", { kind: "write", content: "{}", append: true }],
      ["boards/a/cards/c1.json", { kind: "write", content: "{}" }],
      ["boards/b/history/c1/PC.json", { kind: "write", content: "{}", append: true }],
    ]);
    expect(droppedWithMove(queue, "a", "c1")).toEqual(["boards/a/history/c1/PC.json"]);
  });
});
