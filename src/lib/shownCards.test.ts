import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { CLOSED_PAGE, shownCards } from "./shownCards";

const cards = Array.from({ length: 120 }, (_, i) => ({ id: `c${i}` })) as Card[];

describe("the cards drawn in a column (TOD-250)", () => {
  it("all of them, but in a finished column", () => {
    expect(shownCards({ name: "À faire" }, cards, CLOSED_PAGE)).toBe(cards);
    expect(shownCards({ name: "Terminé" }, cards, CLOSED_PAGE)).toHaveLength(CLOSED_PAGE);
    expect(shownCards({ name: "Abandonné" }, cards, CLOSED_PAGE)).toHaveLength(CLOSED_PAGE);
    expect(shownCards({ name: "Livré", role: "done" }, cards, CLOSED_PAGE)).toHaveLength(CLOSED_PAGE);
    expect(shownCards({ name: "Terminé" }, cards, 200)).toBe(cards);
  });

  it("the dragged one too, wherever it is", () => {
    const shown = shownCards({ name: "Terminé" }, cards, CLOSED_PAGE, "c110");
    expect(shown).toHaveLength(CLOSED_PAGE + 1);
    expect(shown[CLOSED_PAGE].id).toBe("c110");
  });
});
