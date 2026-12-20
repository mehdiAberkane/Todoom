import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { diagnose, differences, findingText, withCopy } from "./doctor";
import { setLang } from "./i18n";

const now = Date.parse("2026-01-10T00:00:00.000Z");
const board = { id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }, { id: "agent", name: "Agent" }], labels: [] } as unknown as Board;
const card = (id: string, extra: Partial<Card> = {}) =>
  ({ id, boardId: "b", columnId: "todo", title: id, description: "", labels: [], links: [], checklist: [], archivedAt: null, updatedAt: "2026-01-10T00:00:00.000Z", ...extra }) as Card;
const names = { card: (id: string) => id, board: () => "Todoom" };

describe("folder health (TOD-162)", () => {
  it("finds duplicate numbers, dead links, orphans, old claims and cards left in « Agent »", () => {
    const claimedBy = { host: "pc", at: "2026-01-01T00:00:00.000Z" };
    const cards = [
      card("a", { number: 1, links: [{ type: "dependsOn", cardId: "gone" }, { type: "relatesTo", cardId: "cold" }] }),
      card("c", { number: 1, columnId: "agent" }),
      card("d", { claimedBy, updatedAt: "2026-01-01T00:00:00.000Z" }),
      card("e", { claimedBy }),
    ];
    const findings = diagnose(
      { boards: [board], cards: { b: cards }, issues: [{ path: "boards/b/cards/broken.json", reason: { code: "invalid_json" } }], conflicts: [] },
      { followers: [{ folder: "comments", cardId: "a" }, { folder: "history", cardId: "lost", boardId: "b" }, { folder: "comments", cardId: "broken" }], coldIds: new Set(["cold"]), now },
    );
    expect(findings.map((f) => f.kind)).toEqual(["ignored", "duplicateNumber", "deadLink", "inAgent", "staleClaim", "orphan"]);
    expect(findings.map((f) => findingText(f, names)).join("\n")).toContain("boards/b/history/lost");
  });

  it("reports two boards with one key, case ignored, and which one keeps it (TOD-274)", () => {
    const other = { ...board, id: "o", name: "Outil", key: "tod", createdAt: "2026-02-01T00:00:00.000Z" } as Board;
    const first = { ...board, createdAt: "2026-01-01T00:00:00.000Z" } as Board;
    const [f] = diagnose({ boards: [other, first], cards: {}, issues: [], conflicts: [] }, { followers: [], coldIds: new Set(), now });
    setLang("fr"); // the text, whatever the language of the computer running the tests
    expect(f).toEqual({ kind: "duplicateKey", key: "TOD", boards: ["b", "o"] });
    expect(findingText(f, { card: (id) => id, board: (id) => (id === "b" ? "Todoom" : "Outil") })).toBe(
      "La clé TOD est celle de plusieurs tableaux : « Todoom » la garde, l'application donne une autre clé à Outil",
    );
  });

  it("compares a conflict copy to the card, and takes its content back without its number", () => {
    const current = card("a", { number: 4, title: "Maintenant" });
    const copy = card("a", { number: 9, title: "Avant", description: "Texte", columnId: "disparue" });
    expect(differences(copy, current, board).map((d) => d.field)).toEqual(["title", "description", "column"]);
    expect(withCopy(current, copy, board)).toMatchObject({ number: 4, title: "Avant", description: "Texte", columnId: "todo" });
  });
});
