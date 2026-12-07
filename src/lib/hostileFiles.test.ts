// Values in a shared file that used to leave the window blank (TOD-153).
import { describe, expect, it } from "vitest";
import { fromTrello } from "./importer";
import { nextUpdatedAt } from "./ids";
import { parse } from "./store";
import { cardProblem, historyProblem, LIMITS } from "./validate";

const board = (more: object = {}) => ({ path: "boards/b/board.json", content: JSON.stringify({ id: "b", name: "B", columns: [{ id: "c", name: "À faire" }], labels: [], ...more }) });
const card = (id: string, more: object = {}) => ({ path: `boards/b/cards/${id}.json`, content: JSON.stringify({ id, boardId: "b", columnId: "c", title: id, ...more }) });

describe("a hostile file is ignored, and the rest is shown", () => {
  it.each([
    ["the latest date JavaScript holds", card("x", { updatedAt: "+275760-09-13T00:00:00.000Z" })],
    ["the year 9999", card("x", { updatedAt: "9999-12-31T23:59:59.999Z" })],
    ["a creation date out of range", card("x", { createdAt: "-000001-01-01T00:00:00.000Z" })],
    ["the id __proto__", card("__proto__")],
    ["the id constructor", card("constructor")],
    ["the id toString", card("toString")],
    ["two checklist items of one id", card("x", { checklist: [{ id: "i", text: "a", done: false }, { id: "i", text: "b", done: true }] })],
  ])("%s", (_name, bad) => {
    const data = parse([board(), card("ok"), bad]);
    expect(data.cards.b.map((c) => c.id)).toEqual(["ok"]);
    expect(data.issues.map((i) => i.path)).toEqual([bad.path]);
  });

  it("two columns of one id leave the board out", () => {
    expect(parse([board({ columns: [{ id: "c", name: "A" }, { id: "c", name: "B" }] })]).issues).toHaveLength(1);
  });

  it("a history writer that is no file name is refused", () => {
    expect(historyProblem({ cardId: "x", writer: "../a", events: [] })).toMatchObject({ field: "writer" });
  });

  it("never fails to date the next version", () => {
    for (const previous of ["+275760-09-13T00:00:00.000Z", "9999-12-31T23:59:59.999Z"]) {
      expect(nextUpdatedAt(previous, Date.UTC(2026, 0, 1))).toBe("2026-01-01T00:00:00.000Z");
    }
  });
});

describe("an import", () => {
  it("is cut to what Todoom reads back", () => {
    const long = "x".repeat(LIMITS.text + 10);
    const [first] = fromTrello({ lists: [{ id: "l", name: long }], cards: [{ id: "1", name: long, desc: long, idList: "l" }] }).cards;
    const saved = { id: "a", title: first.title, description: first.description };
    expect(cardProblem(saved)).toBeNull();
    expect(first.column).toHaveLength(LIMITS.name);
  });
});
