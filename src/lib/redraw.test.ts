import { describe, expect, it } from "vitest";
import { sameColumn } from "../components/ColumnView";
import { finishedPerWeek } from "./timeline";
import type { Board, Card } from "../types";

const card = (id: string, columnId = "a") => ({ id, boardId: "b", columnId, title: id, labels: [], order: 0, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" }) as unknown as Card;

describe("a column is only drawn again for its own cards (TOD-252)", () => {
  const cards = [card("1"), card("2")];
  type P = Parameters<typeof sameColumn>[0];
  const props = {
    column: { id: "a", name: "A" }, cards, labels: [], priorities: [], blockers: new Map(), checklistDone: new Map(), parts: new Map(), comments: {}, attachments: {},
    unsavedIds: new Set<string>(), selectedIds: new Set<string>(), onOpen: () => {}, onSelect: () => {}, actions: {}, colorFor: () => null, total: 2,
  } as unknown as P;

  it("not for what the board's maps say of other columns", () => {
    expect(sameColumn(props, { ...props, blockers: new Map([["9", ["x"]]]), comments: { "9": [1] }, unsavedIds: new Set(["9"]), selectedIds: new Set(["9"]) })).toBe(true);
    expect(sameColumn({ ...props, blockers: new Map([["1", ["x"]]]) }, { ...props, blockers: new Map([["1", ["x"]]]) })).toBe(true);
  });

  it("but for anything of its own", () => {
    const changes: Partial<P>[] = [
      { cards: [cards[0]] }, { total: 3 }, { column: { id: "a", name: "B" } }, { dragged: "1" }, { blockers: new Map([["1", ["x"]]]) },
      { checklistDone: new Map([["2", 1]]) }, { parts: new Map([["1", { done: 1, total: 2 }]]) }, { comments: { "1": [1] } }, { attachments: { "2": [1] } }, { unsavedIds: new Set(["1"]) }, { selectedIds: new Set(["2"]) },
    ];
    for (const change of changes) expect(sameColumn(props, { ...props, ...change }), Object.keys(change)[0]).toBe(false);
  });
});

describe("cards finished per week", () => {
  it("reads a card's history again only when it changed", () => {
    const board = { id: "b", columns: [{ id: "a", name: "À faire" }, { id: "z", name: "Terminé" }] } as unknown as Board;
    const at = new Date(2026, 11, 16, 12).toISOString();
    const moved = [{ at, type: "moved", from: "À faire", to: "Terminé" }] as never;
    const done = card("1", "z");
    const count = (history: never) => finishedPerWeek(board, [done], () => history, 2, new Date(2026, 11, 21)).map((w) => w.count);
    const first = count(moved);
    expect(count(moved)).toEqual(first);
    expect(count([] as never)).toEqual([0, 0]);
  });
});

