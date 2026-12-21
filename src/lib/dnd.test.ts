import { describe, expect, it } from "vitest";
import { translate } from "./dnd";

describe("the style of what a drag moves (TOD-211)", () => {
  it("is a move in whole pixels, and nothing at rest", () => {
    expect(translate({ x: 12.4, y: -3.6 })).toBe("translate3d(12px, -4px, 0)");
    expect(translate({ x: -0.2, y: 0 })).toBe("translate3d(0px, 0px, 0)");
    expect(translate(null)).toBeUndefined();
  });
});
