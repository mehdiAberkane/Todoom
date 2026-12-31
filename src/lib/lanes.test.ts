import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { laneOf, laneRows, lanesOf } from "./lanes";
import { boardProblem } from "./validate";

const board = {
  id: "b",
  name: "B",
  columns: [],
  labels: [
    { id: "bug", name: "Bug", color: "#f00" },
    { id: "ux", name: "UX", color: "#0f0" },
  ],
  createdAt: "",
  updatedAt: "",
} as Board;
const card = (patch: Partial<Card>) => ({ priority: null, labels: [], ...patch }) as Card;

describe("swimlanes", () => {
  it("has one lane per priority or label, then one for the rest", () => {
    expect(lanesOf(board, "priority").map((l) => l.name)).toEqual(["P1", "P2", "P3", null]);
    expect(lanesOf(board, "label").map((l) => l.id)).toEqual(["bug", "ux", ""]);
  });

  it("puts each card in one lane: its priority, or the first of its labels in the board's order", () => {
    expect(laneOf(board, card({ priority: "p2" }), "priority")).toBe("p2");
    expect(laneOf(board, card({ priority: "deleted" }), "priority")).toBe("");
    expect(laneOf(board, card({ labels: ["ux", "bug"] }), "label")).toBe("bug");
    expect(laneOf(board, card({ labels: [] }), "label")).toBe("");
  });

  it("checks a column's collapsed flag and limit when the board is read", () => {
    expect(boardProblem({ id: "b", columns: [{ id: "c", name: "Terminé", collapsed: true, limit: 3 }] })).toBeNull();
    expect(boardProblem({ id: "b", columns: [{ id: "c", name: "x", limit: "3" }] })).toEqual({ code: "bad_field", field: "columns" });
  });
});

describe("the cards of each lane (TOD-331)", () => {
  it("are kept in the columns' order, an empty lane left out", () => {
    const at = { ...board, columns: [{ id: "x", name: "X" }, { id: "y", name: "Y" }] } as Board;
    const byId = new Map([["1", card({ labels: ["ux"] })], ["2", card({})], ["3", card({ labels: ["ux"] })]]);
    const rows = laneRows(at, "label", { x: ["2", "1", "gone"], y: ["3"] }, byId);
    expect(rows.map((r) => [r.lane.id, r.cells])).toEqual([["ux", [["1"], ["3"]]], ["", [["2"], []]]]);
  });
});
