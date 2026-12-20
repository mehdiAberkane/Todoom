import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { attention, boardOverview, columnKind } from "./categoryView";
import { indexCards } from "./links";

const board = (id: string, updatedAt = "2026-12-01T00:00:00.000Z") =>
  ({
    id,
    name: id,
    columns: [
      { id: "todo", name: "À faire" },
      { id: "doing", name: "En cours" },
      { id: "review", name: "A verifier" },
      { id: "failed", name: "Échec" },
      { id: "done", name: "Terminé" },
    ],
    labels: [],
    updatedAt,
  }) as unknown as Board;
const card = (id: string, columnId: string, extra: Partial<Card> = {}) =>
  ({ id, title: id, columnId, archivedAt: null, links: [], checklist: [], labels: [], due: null, updatedAt: "2026-12-10T00:00:00.000Z", ...extra }) as unknown as Card;
const today = "2026-12-20";

describe("the page of a category (TOD-203)", () => {
  it("reads what a column's name says of its cards", () => {
    const kinds = ["À faire", "Backlog", "En cours", "A vérifier", "Echec", "Done", "Give Up"].map((name) => columnKind({ name }));
    expect(kinds).toEqual(["todo", "todo", "doing", "review", "failed", "done", "abandoned"]);
    // A role chosen goes before the name (TOD-205).
    expect(columnKind({ name: "Echec", role: "abandoned" })).toBe("abandoned");
    expect(columnKind({ name: "Done", role: "todo" })).toBe("todo");
  });

  it("gives each board its cards column by column, the work left and its latest change", () => {
    const cards = [
      card("a", "todo"),
      card("b", "todo", { updatedAt: "2026-12-18T09:00:00.000Z" }),
      card("c", "done"),
      card("d", "todo", { archivedAt: "2026-12-02T00:00:00.000Z" }),
      card("e", "todo", { wakeOn: "2026-12-30" }),
    ];
    const o = boardOverview(board("solaris"), cards, today);
    expect(o.columns.map((c) => [c.name, c.kind, c.count])).toEqual([
      ["À faire", "todo", 2],
      ["En cours", "doing", 0],
      ["A verifier", "review", 0],
      ["Échec", "failed", 0],
      ["Terminé", "done", 1],
    ]);
    expect(o.left).toBe(2);
    expect(o.lastChange).toBe("2026-12-18T09:00:00.000Z");
    expect(boardOverview(board("empty"), [], today).lastChange).toBe("2026-12-01T00:00:00.000Z");
  });

  it("lists the cards that ask for a look, each once, the most pressing first", () => {
    const solaris = board("solaris");
    const luna = board("luna");
    const cards = {
      solaris: [
        card("doing", "doing"),
        card("review", "review"),
        card("late", "todo", { due: "2026-12-19" }),
        card("lateInReview", "review", { due: "2026-12-01", updatedAt: "2026-12-15T00:00:00.000Z" }),
        card("dueLater", "todo", { due: "2026-12-21" }),
        card("quiet", "todo"),
        card("doneLate", "done", { due: "2026-12-01" }),
      ],
      luna: [card("failed", "failed"), card("blocked", "todo", { links: [{ type: "dependsOn", cardId: "quiet" }] }), card("free", "todo", { links: [{ type: "dependsOn", cardId: "doneLate" }] })],
    };
    const index = indexCards([solaris, luna], cards);
    expect(attention([solaris, luna], cards, index, today).map((i) => [i.card.id, i.reason, i.board.id])).toEqual([
      ["lateInReview", "review", "solaris"],
      ["review", "review", "solaris"],
      ["failed", "failed", "luna"],
      ["late", "overdue", "solaris"],
      ["blocked", "blocked", "luna"],
      ["doing", "doing", "solaris"],
    ]);
  });
});
