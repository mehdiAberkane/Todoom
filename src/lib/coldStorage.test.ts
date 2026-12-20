import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { archiveDir, coldOf, dueForColdStorage, followsCard, isCold, liveOf, moveInMap } from "./coldStorage";
import { parseCold } from "./coldRead";

const board = { id: "b1", name: "Tableau", columns: [{ id: "todo", name: "À faire" }], labels: [], updatedAt: "1", archivedNumber: 5 } as unknown as Board;
const DAY = 86_400_000;
const now = Date.parse("2026-12-02T12:00:00.000Z");
const ago = (days: number) => new Date(now - days * DAY).toISOString();
const card = (id: string, extra: Partial<Card> = {}) => ({ id, boardId: "b1", columnId: "todo", archivedAt: null, number: 1, ...extra }) as Card;

describe("the archive kept apart (TOD-122)", () => {
  it("takes a card's files there and back by their paths", () => {
    const pairs = [
      ["boards/b1/cards/c1.json", "boards/b1/archive/c1/card.json"],
      ["boards/b1/comments/c1/m1.json", "boards/b1/archive/c1/comments/m1.json"],
      ["boards/b1/history/c1/PC.json", "boards/b1/archive/c1/history/PC.json"],
      ["boards/b1/attachments/c1/a1-photo.png", "boards/b1/archive/c1/attachments/a1-photo.png"],
    ];
    for (const [live, cold] of pairs) {
      expect(coldOf(live)).toBe(cold);
      expect(liveOf(cold)).toBe(live);
      expect(isCold(cold)).toBe(true);
      expect(isCold(live)).toBe(false);
      expect(followsCard(live, "b1", "c1")).toBe(true);
    }
    expect(archiveDir("b1", "c1")).toBe("boards/b1/archive/c1");
    for (const other of ["boards/b1/board.json", "settings.json", "boards/b1/agents/PC-agent.json"]) expect(coldOf(other)).toBeNull();
    for (const other of ["boards/b1/archive/c1/notes.json", "boards/b1/archive/c1/notes/x.json", "boards/b1/cards/c1.json"]) expect(liveOf(other)).toBeNull();
    expect(followsCard("boards/b1/comments/c10/m1.json", "b1", "c1")).toBe(false);
    expect(followsCard("boards/b1/cards/c10.json", "b1", "c1")).toBe(false);
  });

  it("puts away the cards archived over two weeks ago, whose number is kept on the board", () => {
    const cards = [
      card("old", { archivedAt: ago(15), number: 4 }),
      card("recent", { archivedAt: ago(13), number: 3 }),
      card("live", { number: 2 }),
      card("unkept", { archivedAt: ago(40), number: 6 }),
      card("nonumber", { archivedAt: ago(40), number: undefined }),
      card("broken", { archivedAt: "pas une date" }),
      card("elsewhere", { archivedAt: ago(40), boardId: "b2" }),
    ];
    expect(dueForColdStorage(board, cards, now).map((c) => c.id)).toEqual(["old", "nonumber"]);
  });

  it("moves the files of a map as the app moves them on disk, the copy on the board winning on the way back", () => {
    const files: Record<string, string> = {
      "boards/b1/cards/c1.json": "carte",
      "boards/b1/comments/c1/m1.json": "m1",
      "boards/b1/cards/c2.json": "autre",
      "boards/b1/comments/c2/m2.json": "m2",
    };
    moveInMap(files, "b1", "c1", false);
    expect(files).toEqual({
      "boards/b1/archive/c1/card.json": "carte",
      "boards/b1/archive/c1/comments/m1.json": "m1",
      "boards/b1/cards/c2.json": "autre",
      "boards/b1/comments/c2/m2.json": "m2",
    });
    files["boards/b1/cards/c1.json"] = "réécrite";
    moveInMap(files, "b1", "c1", true);
    expect(files).toEqual({
      "boards/b1/cards/c1.json": "réécrite",
      "boards/b1/comments/c1/m1.json": "m1",
      "boards/b1/cards/c2.json": "autre",
      "boards/b1/comments/c2/m2.json": "m2",
    });
  });

  it("reads the archive with the folder's checks, a card also on the board left out", () => {
    const json = (v: unknown) => JSON.stringify(v);
    const cold = (id: string, extra: Record<string, unknown> = {}) => json({ id, columnId: "todo", title: id, updatedAt: "1", archivedAt: ago(40), ...extra });
    const data = parseCold(
      [
        { path: "boards/b1/archive/c1/card.json", content: cold("c1") },
        { path: "boards/b1/archive/c1/comments/m1.json", content: json({ id: "m1", cardId: "c1", text: "Note", createdAt: "1", author: { host: "PC" } }) },
        { path: "boards/b1/archive/c2/card.json", content: cold("c2") },
        { path: "boards/b1/archive/c3/card.json", content: cold("c3", { archivedAt: null }) },
        { path: "boards/b1/archive/c4/card.json", content: "{abîmée" },
        { path: "boards/b1/archive/c5/notes.json", content: cold("c5") },
      ],
      [board],
      { b1: [card("c2")] },
    );
    expect(data.cards.map((c) => c.id)).toEqual(["c1"]);
    expect(data.cards[0].boardId).toBe("b1");
    expect(data.comments.c1?.map((c) => c.text)).toEqual(["Note"]);
  });
});
