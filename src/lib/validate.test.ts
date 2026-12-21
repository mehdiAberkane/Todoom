import { describe, expect, it } from "vitest";
import { boardProblem, cardProblem } from "./validate";

describe("colors (TOD-93)", () => {
  // Colors go into style attributes: only #rrggbb (the app's palettes and color picker) or #rgb.
  const traps = ["red", "#ffff", "#ff4d2e;background:url(x)", "url(https://x)", "#ff4d2e ", "", "#gggggg", "#ff4d2e00"];

  it("a card's color is #rrggbb or nothing", () => {
    for (const color of ["#ff4d2e", "#3DDC84", "#f00", null, undefined]) expect(cardProblem({ id: "x", color })).toBeNull();
    for (const color of traps) expect(cardProblem({ id: "x", color }), color).toEqual({ code: "bad_field", field: "color" });
  });

  it("labels and priorities have a #rrggbb color", () => {
    const board = (field: "labels" | "priorities", color: string) => ({ id: "b", name: "B", columns: [], [field]: [{ id: "l", name: "L", color }] });
    for (const field of ["labels", "priorities"] as const) {
      expect(boardProblem(board(field, "#8338ec"))).toBeNull();
      for (const color of traps) expect(boardProblem(board(field, color)), `${field} ${color}`).toEqual({ code: "bad_field", field });
    }
  });
});

describe("a board's former keys (TOD-277)", () => {
  it("is a list of keys, or nothing", () => {
    const board = (formerKeys: unknown) => ({ id: "b", name: "B", columns: [], labels: [], formerKeys });
    for (const ok of [undefined, [], ["AS", "TS2"]]) expect(boardProblem(board(ok))).toBeNull();
    for (const bad of ["AS", [1], [null]]) expect(boardProblem(board(bad)), JSON.stringify(bad)).toEqual({ code: "bad_field", field: "formerKeys" });
  });
});
