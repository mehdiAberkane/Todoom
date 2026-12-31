import { describe, expect, it } from "vitest";
import type { Board, Card, CardComment, HistoryEvent } from "../types";
import { aroundInQueue, reviewQueue } from "./reviewQueue";

const board = (id: string, review: object, extra: Partial<Board> = {}) => ({ id, columns: [{ id: "todo", name: "À faire" }, { id: "rev", ...review }, { id: "ko", name: "Echec" }], archivedAt: null, ...extra }) as unknown as Board;
const boards = [board("a", { name: "A verifier" }), board("b", { name: "A verifier MacOs", role: "review" }, { category: "k" }), board("gone", { name: "A verifier" }, { archivedAt: "x" })];
const card = (id: string, columnId: string, updatedAt: string) => ({ id, columnId, updatedAt, createdAt: "2026-01-01", archivedAt: null }) as Card;
const cards = { a: [card("late", "rev", "2026-12-30"), card("no", "todo", "2026-01-01"), card("old", "ko", "2026-12-05")], b: [card("first", "rev", "2026-12-31")], gone: [card("x", "rev", "2026-01-01")] };
const move = (at: string, to: string, agent?: string) => ({ at, by: { host: "PC", agent }, field: "column", from: "En cours", to }) as HistoryEvent;
const history = { first: { pc: [move("2026-12-01", "A verifier MacOs")] }, late: { pc: [move("2026-12-20", "A verifier", "Codex")] } };
const comments = { first: [{ id: "m", cardId: "first", createdAt: "2026-12-01", author: { host: "Mac", agent: "Claude" }, text: "" }] as CardComment[] };

describe("the cards to review of every board (TOD-324)", () => {
  it("come by role and not by name, the one waiting longest first, with who handed it back", () => {
    const queue = reviewQueue(boards, cards, history, comments);
    expect(queue.map((i) => [i.card.id, i.since, i.by?.agent ?? null])).toEqual([
      ["first", "2026-12-01", "Claude"],
      ["old", "2026-12-05", null],
      ["late", "2026-12-20", "Codex"],
    ]);
    expect(reviewQueue(boards, cards, history, comments, (b) => b.category === "k").map((i) => i.card.id)).toEqual(["first"]);
  });

  it("lead from one to the next, over those judged meanwhile", () => {
    const waits = (id: string) => id !== "old";
    expect(aroundInQueue(["first", "old", "late"], "first", waits)).toEqual({ at: 1, previous: null, next: "late" });
    expect(aroundInQueue(["first", "old", "late"], "late", waits)).toEqual({ at: 3, previous: "first", next: null });
    expect(aroundInQueue(["first"], "linked", waits)).toBeNull();
  });
});
