import { describe, expect, it } from "vitest";
import { nextSweepBoard, sweepBusy } from "./sweep";

describe("the board that follows in the sweep", () => {
  const ids = ["a", "b", "c", "d"];
  const counts = { a: 3, b: 0, c: 2, d: 1 };

  it("goes to the next board of the list, going round at the end", () => {
    expect(nextSweepBoard(ids, counts, "a")).toBe("c");
    expect(nextSweepBoard(ids, counts, "d")).toBe("a");
  });

  it("skips the boards without cards", () => {
    expect(nextSweepBoard(ids, { a: 1, b: 0, c: 0, d: 0 }, "a")).toBeNull();
    expect(nextSweepBoard(ids, { a: 0, b: 0, c: 0, d: 4 }, "a")).toBe("d");
  });

  it("starts from the first board when none is shown, and gives nothing without boards", () => {
    expect(nextSweepBoard(ids, counts, undefined)).toBe("a");
    expect(nextSweepBoard([], {}, undefined)).toBeNull();
  });

  it("stays put when the shown board is the only one with cards, or is no longer in the list", () => {
    expect(nextSweepBoard(["a"], { a: 5 }, "a")).toBeNull();
    expect(nextSweepBoard(ids, counts, "gone")).toBe("a");
  });
});

describe("the sweep waiting for the user", () => {
  // A page reduced to what the check reads: the focused element, and the selectors found.
  const page = (active: string | null, present: string[] = []) =>
    ({
      activeElement: active ? ({ tagName: active, isContentEditable: false } as unknown as Element) : null,
      querySelector: (sel: string) => (present.some((p) => sel.includes(p)) ? ({} as Element) : null),
    }) as Pick<Document, "activeElement" | "querySelector">;

  it("is free on a quiet page", () => {
    expect(sweepBusy(page("BODY"))).toBe(false);
    expect(sweepBusy(page(null))).toBe(false);
  });

  it("waits while the user types, while a window is open and while a card or a column is dragged", () => {
    expect(sweepBusy(page("INPUT"))).toBe(true);
    expect(sweepBusy(page("TEXTAREA"))).toBe(true);
    expect(sweepBusy(page("BODY", [".modal"]))).toBe(true);
    expect(sweepBusy(page("BODY", [".card.overlay"]))).toBe(true);
    expect(sweepBusy(page("BODY", [".column.overlay"]))).toBe(true);
  });
});
