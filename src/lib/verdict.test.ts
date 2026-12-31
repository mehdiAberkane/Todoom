import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { accepted, awaitsVerdict, sentBack } from "./verdict";

const board = { columns: [{ id: "bl", name: "Backlog" }, { id: "todo", name: "À faire" }, { id: "mac", name: "A verifier MacOs", role: "review" }, { id: "ko", name: "Echec" }, { id: "done", name: "Terminé" }] } as Board;
const card = (id: string, columnId: string, order: number, extra: Partial<Card> = {}) => ({ id, columnId, order, archivedAt: null, claimedBy: null, ...extra }) as Card;
const cards = [card("t1", "todo", -3), card("t2", "todo", 4), card("gone", "todo", -9, { archivedAt: "x" }), card("d", "done", 2)];
const reviewed = card("r", "mac", 7, { claimedBy: { host: "PC", at: "x" } });

describe("the verdict on a card to review (TOD-323)", () => {
  it("is asked in a review column, by its role, and in « Echec »", () => {
    expect(["bl", "todo", "mac", "ko", "done"].filter((c) => awaitsVerdict(card("x", c, 0), board))).toEqual(["mac", "ko"]);
    expect(awaitsVerdict(card("x", "mac", 0, { archivedAt: "x" }), board)).toBe(false);
  });

  it("puts it with the finished ones, or first to take, and frees it", () => {
    expect(accepted(reviewed, board, cards)).toMatchObject({ columnId: "done", order: 3, claimedBy: null });
    expect(sentBack(reviewed, board, cards)).toMatchObject({ columnId: "todo", order: -4, claimedBy: null });
    expect(sentBack(reviewed, board, [])).toMatchObject({ order: 0 });
    expect(accepted(reviewed, board, [])).toMatchObject({ order: 0 });
  });

  it("isn't given without a column to put it in", () => {
    const bare = { columns: [{ id: "mac", name: "Review" }] } as Board;
    expect([accepted(reviewed, bare, []), sentBack(reviewed, bare, [])]).toEqual([null, null]);
  });
});
