import { describe, expect, it } from "vitest";
import type { Active, Over } from "@dnd-kit/core";
import { dragAccessibility, translate } from "./dnd";
import { setLang } from "./i18n";

describe("the style of what a drag moves (TOD-211)", () => {
  it("is a move in whole pixels, and nothing at rest", () => {
    expect(translate({ x: 12.4, y: -3.6 })).toBe("translate3d(12px, -4px, 0)");
    expect(translate({ x: -0.2, y: 0 })).toBe("translate3d(0px, 0px, 0)");
    expect(translate(null)).toBeUndefined();
  });
});

describe("what a drag says to a screen reader (TOD-256)", () => {
  const names: Record<string, string> = { "card:x1": "la carte « Payer »", "col:c2": "la colonne « Fait »" };
  const active = { id: "card:x1" } as Active;
  const over = { id: "col:c2" } as Over;

  it("names the card and the place, in the interface's language", () => {
    setLang("fr");
    const { announcements: a, screenReaderInstructions } = dragAccessibility((id) => names[id]);
    const event = { active, over };
    expect(a.onDragStart({ active })).toBe("Pris : la carte « Payer ».");
    expect(a.onDragOver(event)).toBe("la carte « Payer » : au niveau de la colonne « Fait ».");
    expect(a.onDragEnd(event)).toBe("Déposé : la carte « Payer », au niveau de la colonne « Fait ».");
    expect(a.onDragCancel(event)).toContain("Annulé");
    expect(a.onDragEnd({ active, over: null })).toContain("Annulé");
    expect(a.onDragOver({ active, over: { id: "card:x1" } as Over })).toContain("à sa place");
    expect(a.onDragOver({ active, over: null })).toContain("hors de toute place");
    expect(screenReaderInstructions.draggable).toContain("Espace");
    setLang("en");
    expect(a.onDragStart({ active })).toBe("Picked up: la carte « Payer ».");
    setLang("fr");
  });
});
