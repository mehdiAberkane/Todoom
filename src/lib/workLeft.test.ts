import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { workLeft, workLeftByBoard } from "./workLeft";

const board = (id: string) =>
  ({
    id,
    name: id,
    columns: [
      { id: "backlog", name: "Backlog" },
      { id: "todo", name: "À faire" },
      { id: "review", name: "A verifier" },
      { id: "done", name: "Terminé" },
    ],
  }) as unknown as Board;
const card = (id: string, columnId: string, extra: Partial<Card> = {}) => ({ id, boardId: "b1", columnId, archivedAt: null, ...extra }) as Card;
const today = "2026-12-09";

describe("the work left on a board", () => {
  it("counts every card outside the « done » columns, Backlog and review included", () => {
    const cards = [card("a", "backlog"), card("b", "todo"), card("c", "review"), card("d", "done"), card("e", "done")];
    expect(workLeft(board("b1"), cards, today)).toBe(3);
  });

  it("leaves out the cards given up, in a column named so or chosen so (TOD-205)", () => {
    const b = { ...board("b1"), columns: [...board("b1").columns, { id: "gaveup", name: "Give Up" }, { id: "parking", name: "Parking", role: "abandoned" }] } as Board;
    expect(workLeft(b, [card("a", "done"), card("b", "gaveup"), card("c", "parking")], today)).toBe(0);
    expect(workLeft(b, [card("a", "todo"), card("b", "gaveup")], today)).toBe(1);
  });

  it("is nothing when every card is done, or when there are none", () => {
    expect(workLeft(board("b1"), [card("a", "done")], today)).toBe(0);
    expect(workLeft(board("b1"), [], today)).toBe(0);
  });

  it("leaves out archived cards and a routine's next card still waiting", () => {
    const cards = [card("a", "todo", { archivedAt: "2026-12-01T00:00:00Z" }), card("b", "todo", { wakeOn: "2026-12-20" }), card("c", "todo", { wakeOn: today })];
    expect(workLeft(board("b1"), cards, today)).toBe(1);
  });

  it("counts a card whose column was deleted, and every card of an unknown board", () => {
    expect(workLeft(board("b1"), [card("a", "gone")], today)).toBe(1);
    expect(workLeft(undefined, [card("a", "done")], today)).toBe(1);
  });

  it("is given for each board by id", () => {
    const cards = { b1: [card("a", "done")], b2: [card("b", "todo", { boardId: "b2" })] };
    expect(workLeftByBoard([board("b1"), board("b2")], cards, today)).toEqual({ b1: 0, b2: 1 });
  });
});
