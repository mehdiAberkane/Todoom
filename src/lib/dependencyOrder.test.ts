import { describe, expect, it } from "vitest";
import type { Board, Card, Column } from "../types";
import cases from "./dependencyOrder.cases.json";
import { dropPlan, orderColumn } from "./sorting";

// The same cases are run by the Python agent (agent/test_todoom_agent.py).
describe("a card stays below the ones it waits on (TOD-172)", () => {
  it.each(cases)("$name", ({ column, board, cards, expected }) => {
    expect(orderColumn(cards as unknown as Card[], column as Column, board as unknown as Board, "2026-02-01").map((c) => c.id)).toEqual(expected);
  });

  const column = { name: "À faire" } as Column;
  const card = (id: string, order: number, deps: string[] = []) =>
    ({ id, order, priority: null, due: null, createdAt: "", updatedAt: "", archivedAt: null, links: deps.map((cardId) => ({ type: "dependsOn", cardId })) }) as unknown as Card;
  const drop = (cards: Card[], wanted: string, moved: string) => dropPlan(cards, wanted.split(""), moved.split(""), column, {} as Board);

  it("puts a card dropped above the one it waits on just below it, and says so", () => {
    const cards = [card("a", 0), card("x", 1), card("b", 2, ["a"])];
    expect(drop(cards, "bax", "b")).toEqual({ ids: ["a", "b", "x"], waits: { card: "b", on: "a" } });
    expect(drop(cards, "xab", "x")).toEqual({ ids: ["x", "a", "b"], waits: null });
  });

  it("lets the waiting card follow the one it waits on", () => {
    const cards = [card("a", 0), card("b", 1, ["a"]), card("c", 2)];
    const { ids } = drop(cards, "bca", "a");
    expect(ids).toEqual(["b", "c", "a"]);
    const written = cards.map((c) => ({ ...c, order: ids.indexOf(c.id) }));
    expect(orderColumn(written, column, {} as Board).map((c) => c.id)).toEqual(["c", "a", "b"]);
  });

  it("works out places from the cards' own order, so no other card is rewritten for the rule", () => {
    // « b » is shown under « a » though its own order is first: dropping « x » last keeps it so.
    const cards = [card("b", 0, ["a"]), card("a", 1), card("x", 2), card("y", 3)];
    expect(drop(cards, "abyx", "x").ids).toEqual(["b", "a", "y", "x"]);
  });
});
