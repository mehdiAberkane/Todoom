import { describe, expect, it } from "vitest";
import { extended, nextCard, nextInLanes } from "./keys";

describe("moving between cards with the arrows", () => {
  const columns = [["a1", "a2", "a3"], [], ["c1"], ["d1", "d2"]];

  it("starts on the first card when none is chosen", () => {
    expect(nextCard(columns, null, "ArrowDown")).toBe("a1");
    expect(nextCard([[], []], null, "ArrowDown")).toBeNull();
  });

  it("goes up and down in the column, stopping at its ends", () => {
    expect(nextCard(columns, "a1", "ArrowDown")).toBe("a2");
    expect(nextCard(columns, "a3", "ArrowDown")).toBe("a3");
    expect(nextCard(columns, "a1", "ArrowUp")).toBe("a1");
  });

  it("jumps over empty columns, to the same height or the last card", () => {
    expect(nextCard(columns, "a3", "ArrowRight")).toBe("c1");
    expect(nextCard(columns, "c1", "ArrowRight")).toBe("d1");
    expect(nextCard(columns, "d2", "ArrowLeft")).toBe("c1");
    expect(nextCard(columns, "d2", "ArrowRight")).toBe("d2");
  });
});

describe("in lanes (TOD-331)", () => {
  // Two lanes, three columns.
  const rows = [
    [["a1", "a2"], [], ["c1"]],
    [["a3"], ["b1"], []],
  ];

  it("follows the column from lane to lane, and stays in the lane sideways", () => {
    expect(nextInLanes(rows, null, "ArrowDown")).toBe("a1");
    expect(nextInLanes(rows, "a2", "ArrowDown")).toBe("a3");
    expect(nextInLanes(rows, "a3", "ArrowUp")).toBe("a2");
    expect(nextInLanes(rows, "a2", "ArrowRight")).toBe("c1");
    expect(nextInLanes(rows, "c1", "ArrowDown")).toBe("c1");
    expect(nextInLanes(rows, "b1", "ArrowLeft")).toBe("a3");
    expect(nextInLanes([], null, "ArrowDown")).toBeNull();
  });
});

describe("extending the selection with Shift + arrow (TOD-331)", () => {
  it("takes the card left and the one reached, and lets go when coming back", () => {
    let s = extended(new Set(["z"]), "a", "b");
    s = extended(s, "b", "c");
    expect([...s].sort()).toEqual(["a", "b", "c", "z"]);
    expect([...extended(s, "c", "b")].sort()).toEqual(["a", "b", "z"]);
    // The last card of a column: nothing further, itself selected.
    expect([...extended(new Set(), "c", "c")]).toEqual(["c"]);
  });
});
