import { describe, expect, it } from "vitest";
import type { Board } from "../types";
import { ImportRefused, prepareImport } from "./importBoard";
import { fromTrello, type ImportedBoard } from "./importer";
import { boardProblem, cardProblem, commentProblem } from "./validate";

const AT = "2026-12-12T10:00:00.000Z";
const author = { host: "PC" };

const imported = (more: Partial<ImportedBoard> = {}): ImportedBoard => ({
  name: "Projet",
  source: "trello",
  columns: ["À faire", "Terminé"],
  labels: [{ name: "Bug", color: "#ff4d2e" }],
  cards: [],
  ...more,
});
const card = (title: string, more: object = {}) => ({ title, description: "", column: "À faire", labels: [], due: null, checklist: [], archived: false, comments: [], ...more });

describe("preparing an import (TOD-187)", () => {
  it("takes the date of the import for a comment whose date can't be read, and keeps the rest", () => {
    const trello = {
      name: "Projet",
      lists: [{ id: "L", name: "À faire" }],
      cards: [{ id: "a", name: "Première", idList: "L" }, { id: "b", name: "Seconde", idList: "L" }],
      actions: ["2026-99-99T10:00:00Z", "", "2026-11-01T09:00:00Z"].map((date) => ({ type: "commentCard", date, data: { card: { id: "a" }, text: `le ${date}` } })),
    };
    const { board, cards, comments, skipped } = prepareImport(fromTrello(trello), [], author, AT);
    expect(cards.map((c) => [c.number, c.title, c.order])).toEqual([[1, "Première", 0], [2, "Seconde", 1]]);
    expect(comments.map((c) => c.createdAt).sort()).toEqual(["2026-11-01T09:00:00.000Z", AT, AT]);
    expect(skipped).toEqual({ cards: [], comments: 0 });
    expect([boardProblem(board), ...cards.map(cardProblem), ...comments.map(commentProblem)].filter(Boolean)).toEqual([]);
  });

  it("leaves out what Todoom couldn't read back, and says so", () => {
    const { cards, comments, skipped } = prepareImport(
      imported({
        cards: [
          card("x".repeat(501), { comments: [{ author: "A", date: AT, text: "perdu avec sa carte" }] }),
          card("Gardée", { labels: ["Bug", "Inconnue"], comments: [{ author: "A", date: AT, text: "y".repeat(100_001) }, { author: "A", date: AT, text: "Bien" }] }),
        ],
      }),
      [],
      author,
      AT,
    );
    // Numbers and places have no hole.
    expect(cards.map((c) => [c.title, c.number, c.order, c.labels.length])).toEqual([["Gardée", 1, 0, 1]]);
    expect(comments).toHaveLength(1);
    expect(skipped).toEqual({ cards: ["x".repeat(501)], comments: 1 });
  });

  it("refuses the whole import when its board couldn't be read back", () => {
    expect(() => prepareImport(imported({ name: "n".repeat(201) }), [], author, AT)).toThrow(ImportRefused);
  });

  it("puts the board after the others, with the fields given", () => {
    const existing = [{ order: 4 }, {}] as Board[];
    const { board } = prepareImport(imported(), existing, author, AT, { name: "Autre", key: "AUT" });
    expect(board).toMatchObject({ order: 5, name: "Autre", key: "AUT" });
    expect(board.columns.map((c) => !!c.collapsed)).toEqual([false, true]);
  });
});
