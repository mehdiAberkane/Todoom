import { describe, expect, it } from "vitest";
import type { Board, Card, CardComment } from "../types";
import { withBoard, withComment, withMoved, withoutComment } from "./dataEdits";

const comment = (id: string, text = id) => ({ id, cardId: "c", text, createdAt: "", author: { host: "PC" } }) as CardComment;
const card = (id: string, boardId: string) => ({ id, boardId }) as Card;

describe("what is in memory, changed before the disk is", () => {
  it("adds a comment, replaces it and takes it away", () => {
    const one = withComment({ comments: {} as Record<string, CardComment[]> }, comment("m1"));
    const two = withComment(one, comment("m2"));
    expect(two.comments.c.map((c) => c.id)).toEqual(["m1", "m2"]);
    expect(withComment(two, comment("m1", "new")).comments.c.map((c) => c.text)).toEqual(["m2", "new"]);
    expect(withoutComment(two, comment("m1")).comments.c.map((c) => c.id)).toEqual(["m2"]);
    expect(withoutComment({ comments: {} as Record<string, CardComment[]> }, comment("m1")).comments.c).toEqual([]);
  });

  it("moves a card to another board, once", () => {
    const d = { cards: { a: [card("x", "a"), card("y", "a")] } as Record<string, Card[]> };
    const once = withMoved(d, card("x", "b"), "a");
    expect([once.cards.a.map((c) => c.id), once.cards.b.map((c) => c.id)]).toEqual([["y"], ["x"]]);
    expect(withMoved(once, card("x", "b"), "a").cards.b).toHaveLength(1);
  });

  it("puts a board in its place", () => {
    const d = { boards: [{ id: "a" }, { id: "b" }] as Board[] };
    expect(withBoard(d, { id: "a", name: "New" } as Board).boards.map((b) => b.name)).toEqual(["New", undefined]);
  });
});
