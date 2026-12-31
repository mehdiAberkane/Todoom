import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import type { Located } from "./links";
import { askedCard, cardAt, cardHash } from "./cardAddress";

describe("the address of a card (TOD-333)", () => {
  it("gives back the card it was made for, by id or by short id", () => {
    const index = new Map<string, Located>([["mx1", { board: { id: "b", key: "TOD" } as Board, card: { id: "mx1", number: 12 } as Card }]]);
    expect(askedCard(cardHash("mx1"))).toBe("mx1");
    expect(cardAt(askedCard("#card=tod-12")!, index)?.card.id).toBe("mx1");
    expect(cardAt("TOD-13", index)).toBeNull();
    for (const none of ["", "#", "#card=", "#other=1"]) expect(askedCard(none)).toBeNull();
  });
});
