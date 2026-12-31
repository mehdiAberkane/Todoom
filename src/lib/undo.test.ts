import { describe as group, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { describe, follow, holds, returned, undoPlan, withEntry, type UndoEntry, type UndoGroup } from "./undo";

const card = (id: string, extra: Partial<Card> = {}) =>
  ({ id, boardId: "b", columnId: "todo", order: 0, title: id, archivedAt: null, updatedAt: "1", ...extra }) as Card;
const board = (extra: Partial<Board> = {}) =>
  ({ id: "b", name: "B", columns: [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé" }], labels: [], updatedAt: "1", ...extra }) as Board;
const of = (entries: UndoEntry[]): UndoGroup => ({ id: 1, entries, deleted: {} });

group("what an action did", () => {
  it("names a drag, even when the cards around were reordered", () => {
    expect(describe(of([{ kind: "card", id: "a", before: card("a"), after: card("a", { columnId: "done", order: 3 }) }, { kind: "card", id: "b", before: card("b", { order: 1 }), after: card("b", { order: 2 }) }]))).toEqual({ key: "undo.moved", n: 1 });
    expect(describe(of([{ kind: "card", id: "b", before: card("b", { order: 1 }), after: card("b", { order: 2 }) }])).key).toBe("undo.moved");
  });

  it("names an archive, a restore, a deletion, a new card and an edit", () => {
    expect(describe(of([{ kind: "card", id: "a", before: card("a"), after: card("a", { archivedAt: "x" }) }])).key).toBe("undo.archived");
    expect(describe(of([{ kind: "card", id: "a", before: card("a", { archivedAt: "x" }), after: card("a") }])).key).toBe("undo.restored");
    expect(describe(of([{ kind: "card", id: "a", before: card("a"), after: null }])).key).toBe("undo.deleted");
    expect(describe(of([{ kind: "card", id: "a", before: null, after: card("a") }])).key).toBe("undo.created");
    expect(describe(of([{ kind: "card", id: "a", before: card("a"), after: card("a", { title: "New" }) }])).key).toBe("undo.edited");
    expect(describe(of([{ kind: "card", id: "a", before: card("a"), after: card("a", { archivedAt: "x" }) }, { kind: "card", id: "b", before: card("b"), after: card("b", { archivedAt: "x" }) }]))).toEqual({ key: "undo.archived", n: 2 });
  });

  it("names a column deleted with its cards archived", () => {
    const entries: UndoEntry[] = [
      { kind: "card", id: "a", before: card("a", { columnId: "done" }), after: card("a", { columnId: "done", archivedAt: "x" }) },
      { kind: "board", id: "b", before: board(), after: board({ columns: [{ id: "todo", name: "À faire" }] }) },
    ];
    expect(describe(of(entries)).key).toBe("undo.columnDeleted");
  });
});

group("grouping", () => {
  it("keeps the first state and the last one of a card changed twice", () => {
    let entries = withEntry([], { kind: "card", id: "a", before: card("a"), after: card("a", { title: "1" }) });
    entries = withEntry(entries, { kind: "card", id: "a", before: card("a", { title: "1" }), after: card("a", { title: "2" }) });
    expect(entries).toEqual([{ kind: "card", id: "a", before: card("a"), after: card("a", { title: "2" }) }]);
  });

  it("forgets a card made and deleted in the same action", () => {
    const entries = withEntry([{ kind: "card", id: "a", before: null, after: card("a") }], { kind: "card", id: "a", before: card("a"), after: null });
    expect(entries).toEqual([]);
  });
});

group("undoing", () => {
  const after = card("a", { columnId: "done", updatedAt: "5" });
  const entries: UndoEntry[] = [
    { kind: "card", id: "a", before: card("a"), after },
    { kind: "card", id: "new", before: null, after: card("new", { updatedAt: "5" }) },
    { kind: "card", id: "gone", before: card("gone"), after: null },
  ];

  it("writes back what the action changed", () => {
    const now: Record<string, Card> = { a: after, new: card("new", { updatedAt: "5" }) };
    const plan = undoPlan(of(entries), (id) => now[id], () => undefined);
    expect(plan.save).toEqual([card("a", { updatedAt: "5" })]);
    expect(plan.remove.map((c) => c.id)).toEqual(["new"]);
    expect(plan.recreate.map((c) => c.id)).toEqual(["gone"]);
    expect(plan.stale).toBe(0);
  });

  it("leaves alone what was changed since, here or elsewhere", () => {
    const now: Record<string, Card> = { a: { ...after, updatedAt: "6" }, new: card("new", { updatedAt: "5" }), gone: card("gone") };
    const plan = undoPlan(of(entries), (id) => now[id], () => undefined);
    expect(plan.save).toEqual([]);
    expect(plan.recreate).toEqual([]);
    expect(plan.stale).toBe(2);
  });

  it("puts a board back as it was, if unchanged since", () => {
    const g = of([{ kind: "board", id: "b", before: board(), after: board({ columns: [], updatedAt: "2" }) }]);
    expect(undoPlan(g, () => undefined, () => board({ columns: [], updatedAt: "2" })).boards).toEqual([board({ updatedAt: "2" })]);
    expect(undoPlan(g, () => undefined, () => board({ updatedAt: "3" })).stale).toBe(1);
  });
});

group("a card moved to another board (TOD-104)", () => {
  const before = card("a", { boardId: "home", number: 4, updatedAt: "1" });
  const after = card("a", { boardId: "nyx", number: 9, updatedAt: "2" });
  const move: UndoEntry = { kind: "boardMove", id: "a", before, after, boardName: "Nyx" };
  const boards: Record<string, Board> = { home: board({ id: "home" }), nyx: board({ id: "nyx" }) };

  it("says where it went", () => {
    expect(describe(of([move]))).toEqual({ key: "undo.movedToBoard", n: 1, params: { board: "Nyx" } });
  });

  it("goes back to its board while it is as the move left it", () => {
    const plan = undoPlan(of([move]), () => after, (id) => boards[id]);
    expect(plan.moveBack).toEqual([{ now: after, to: before }]);
    expect(plan.stale).toBe(0);
  });

  it("is left alone when it changed since, moved again, or its board is in the trash or gone", () => {
    expect(undoPlan(of([move]), () => ({ ...after, updatedAt: "3" }), (id) => boards[id]).stale).toBe(1);
    expect(undoPlan(of([move]), () => ({ ...after, boardId: "other" }), (id) => boards[id]).stale).toBe(1);
    expect(undoPlan(of([move]), () => undefined, (id) => boards[id]).stale).toBe(1);
    expect(undoPlan(of([move]), () => after, (id) => (id === "home" ? board({ id, archivedAt: "x" }) : boards[id])).stale).toBe(1);
    expect(undoPlan(of([move]), () => after, (id) => (id === "home" ? undefined : boards[id])).moveBack).toEqual([]);
  });

  it("takes back its old number, unless a card made there since has it", () => {
    const now = { ...after, updatedAt: "5" };
    expect(returned(before, now, [card("b", { boardId: "home", number: 3 })])).toEqual({ ...before, updatedAt: "5" });
    expect(returned(before, now, [card("b", { boardId: "home", number: 4 }), card("c", { boardId: "home", number: 7 })]).number).toBe(8);
    // Above the numbers gone to the archive (TOD-124).
    expect(returned(before, now, [card("b", { boardId: "home", number: 4 }), card("c", { boardId: "home", number: 7 })], 20).number).toBe(21);
  });

  it("stays one move when the same action, or a number given by the app, changes it on its new board", () => {
    const edited = { ...after, title: "x", updatedAt: "3" };
    expect(withEntry([move], { kind: "card", id: "a", before: after, after: edited })).toEqual([{ ...move, after: edited }]);
    expect(holds(move, { kind: "card", id: "a", before: after, after: edited })).toBe(true);
    expect(holds(move, { kind: "card", id: "a", before: null, after: { ...edited, boardId: "home" } })).toBe(false);
    expect(holds(move, { kind: "card", id: "b", before: null, after: edited })).toBe(false);
  });
});

group("redo (TOD-165)", () => {
  const edit = of([{ kind: "card", id: "a", before: card("a"), after: card("a", { title: "New", updatedAt: "2" }) }]);
  // What undoing it writes, as a group: reverting that one does the action again.
  const undone = of([{ kind: "card", id: "a", before: card("a", { title: "New", updatedAt: "2" }), after: card("a", { updatedAt: "3" }) }]);

  it("does again what was undone, unless the card changed since", () => {
    expect(undoPlan(undone, () => card("a", { updatedAt: "3" }), () => board()).save[0].title).toBe("New");
    expect(undoPlan(undone, () => card("a", { title: "Elsewhere", updatedAt: "4" }), () => board())).toMatchObject({ save: [], stale: 1 });
  });

  it("lets an earlier action follow what an undo or a redo wrote, so it can still be reverted", () => {
    const groups = [of([...edit.entries])];
    follow(groups, { kind: "card", id: "a", before: card("a", { title: "New", updatedAt: "2" }), after: card("a", { title: "New", updatedAt: "5" }) });
    expect(undoPlan(groups[0], () => card("a", { updatedAt: "5" }), () => board()).stale).toBe(0);
  });
});

group("an action, then a change by someone else (TOD-222)", () => {
  const dragged = () => of([{ kind: "card", id: "a", before: card("a"), after: card("a", { columnId: "todo", updatedAt: "2" }) }]);
  const agent = card("a", { columnId: "doing", branch: "feat/x", claimedBy: { host: "PC", at: "x" }, updatedAt: "3" });

  it("is not followed by a write the app makes over it: undoing is then stale, the agent's work stays", () => {
    const groups = [dragged()];
    // The app writes on its own over the agent's version (a PR merged, a number).
    const auto = { ...agent, mergeRequest: { url: "u", state: "merged" }, updatedAt: "4" } as never;
    follow(groups, { kind: "card", id: "a", before: agent, after: auto });
    expect(groups[0].entries[0].after?.updatedAt).toBe("2");
    expect(undoPlan(groups[0], () => auto, () => board())).toMatchObject({ save: [], stale: 1 });
  });

  it("drag, change elsewhere, drag, undo, undo: the second undo is stale", () => {
    const first = dragged();
    // The second drag (agent → review) is undone: the agent's version written back, from that drag's end.
    const undone = { ...agent, updatedAt: "5" };
    follow([first], { kind: "card", id: "a", before: { ...agent, columnId: "review", updatedAt: "4" }, after: undone });
    expect(undoPlan(first, () => undone, () => board())).toMatchObject({ save: [], stale: 1 });
  });

  it("is still followed by the app's own write right after the action (a number given)", () => {
    const groups = [dragged()];
    follow(groups, { kind: "card", id: "a", before: card("a", { columnId: "todo", updatedAt: "2" }), after: card("a", { columnId: "todo", number: 7, updatedAt: "3" }) });
    expect(undoPlan(groups[0], () => card("a", { columnId: "todo", number: 7, updatedAt: "3" }), () => board()).save).toHaveLength(1);
  });
});

group("a reason written with an action (TOD-325)", () => {
  it("comes and goes with the cards that go back, and stays on one changed since", () => {
    const said = (cardId: string) => ({ comment: { id: `m-${cardId}`, cardId, text: "No", createdAt: "", author: { host: "PC" } }, boardId: "b", added: true });
    const refused: UndoGroup = {
      ...of(["a", "b"].map((id) => ({ kind: "card", id, before: card(id), after: card(id, { columnId: "off", updatedAt: "2" }) }))),
      said: [said("a"), said("b")],
    };
    const now: Record<string, Card> = { a: card("a", { columnId: "off", updatedAt: "2" }), b: card("b", { columnId: "off", updatedAt: "9" }) };
    const plan = undoPlan(refused, (id) => now[id], () => board());
    expect(plan.said.map((s) => s.comment.cardId)).toEqual(["a"]);
    expect(plan.stale).toBe(1);
  });
});
