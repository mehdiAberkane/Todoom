import { describe, expect, it } from "vitest";
import type { Board, Card, HistoryEvent } from "../types";
import { capped, changesBetween, MAX_HISTORY_EVENTS, mergedHistory, writerName } from "./activity";
import { commentProblem, historyProblem } from "./validate";

const board: Board = {
  id: "b1",
  name: "Todoom",
  columns: [
    { id: "todo", name: "À faire" },
    { id: "doing", name: "En cours" },
  ],
  labels: [{ id: "l1", name: "Bug", color: "#f00" }],
  createdAt: "",
  updatedAt: "",
};

const card: Card = {
  id: "c1",
  boardId: "b1",
  columnId: "todo",
  order: 0,
  title: "Un",
  description: "",
  labels: [],
  priority: null,
  due: null,
  checklist: [],
  links: [],
  branch: null,
  mergeRequest: null,
  claimedBy: null,
  archivedAt: null,
  createdAt: "",
  updatedAt: "",
};

describe("history", () => {
  it("records a creation and the changes worth a line, with names", () => {
    expect(changesBetween(undefined, card, board)).toEqual([{ field: "created", to: "À faire" }]);
    const next = { ...card, columnId: "doing", title: "Deux", priority: "p1", labels: ["l1"], due: "2026-12-01", description: "x" };
    expect(changesBetween(card, next, board)).toEqual([
      { field: "column", from: "À faire", to: "En cours" },
      { field: "title", from: "Un", to: "Deux" },
      { field: "priority", from: null, to: "P1" },
      { field: "labels", from: null, to: "Bug" },
      { field: "due", from: null, to: "2026-12-01" },
      { field: "description" },
    ]);
    expect(changesBetween(card, { ...card, archivedAt: "2026-01-01" }, board)).toEqual([{ field: "archived", to: "archived" }]);
  });

  it("ignores position, number, links and checklist", () => {
    const moved = { ...card, order: 5, number: 3, links: [{ type: "relatesTo" as const, cardId: "x" }], checklist: [{ id: "i", text: "t", done: true }] };
    expect(changesBetween(card, moved, board)).toEqual([]);
  });

  it("merges every writer, oldest first, and names writers safely", () => {
    const by = { host: "PC" };
    const merged = mergedHistory({
      PC: [{ at: "2026-01-02", by, field: "title" }],
      "PC-cli": [{ at: "2026-01-01", by, field: "created" }],
    });
    expect(merged.map((e) => e.field)).toEqual(["created", "title"]);
    expect(writerName("Mon PC.local", "cli")).toBe("Mon_PC_local-cli");
  });

  it("keeps a card's merged history while it is the same object (TOD-106)", () => {
    const by = { host: "PC" };
    const history: Record<string, HistoryEvent[]> = { PC: [{ at: "2026-01-02", by, field: "title" }], cli: [{ at: "2026-01-01", by, field: "created" }] };
    const first = mergedHistory(history);
    expect(mergedHistory(history)).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    const changed: Record<string, HistoryEvent[]> = { ...history, PC: [...history.PC, { at: "2026-01-03", by, field: "column" }] };
    expect(mergedHistory(changed).map((e) => e.field)).toEqual(["created", "title", "column"]);
    expect(mergedHistory(changed)).not.toBe(first);
    expect(mergedHistory(undefined)).toEqual([]);
  });

  it("checks the files when they are read", () => {
    const comment = { id: "k", cardId: "c1", createdAt: "2026-01-01", author: { host: "PC" }, text: "ok" };
    expect(commentProblem(comment)).toBeNull();
    expect(commentProblem({ ...comment, author: "PC" })).toEqual({ code: "bad_field", field: "author" });
    expect(historyProblem({ cardId: "c1", writer: "PC", events: [{ at: "x", by: { host: "PC" }, field: "title" }] })).toBeNull();
    expect(historyProblem({ cardId: "c1", writer: "PC", events: [{ at: "x", field: "title" }] })).toEqual({ code: "bad_field", field: "events" });
  });
});

describe("a writer's history file is capped (TOD-92)", () => {
  const by = { host: "PC" };
  const ev = (i: number, field: HistoryEvent["field"] = "title"): HistoryEvent => ({ at: `2026-11-01T00:00:${String(i).padStart(6, "0")}Z`, by, field, to: String(i) });

  it("keeps a short history as it is", () => {
    const events = [ev(0, "created"), ev(1), ev(2)];
    expect(capped(events)).toBe(events);
  });

  it("keeps the latest events and the card's creation first", () => {
    const events = [ev(0, "created"), ...Array.from({ length: 1100 }, (_, i) => ev(i + 1))];
    const kept = capped(events);
    expect(kept).toHaveLength(MAX_HISTORY_EVENTS);
    expect(kept[0]).toBe(events[0]);
    expect(kept[1].to).toBe("102");
    expect(kept[kept.length - 1].to).toBe("1100");
  });

  it("keeps only the latest when this writer never created the card", () => {
    const kept = capped(Array.from({ length: 5 }, (_, i) => ev(i)), 3);
    expect(kept.map((e) => e.to)).toEqual(["2", "3", "4"]);
  });
});
