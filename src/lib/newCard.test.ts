import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { indexCards, withLink } from "./links";
import { clipTitle, fitTitle, isEmptyNew, linkedBack, onBoard, placed } from "./newCard";
import { LIMITS } from "./validate";

const board = (id: string, columns: string[], patch: Partial<Board> = {}): Board => ({
  id,
  name: id,
  columns: columns.map((name, i) => ({ id: `${id}-c${i}`, name })),
  labels: [],
  createdAt: "",
  updatedAt: "",
  ...patch,
});

const card = (id: string, boardId: string, columnId: string, patch: Partial<Card> = {}): Card => ({
  id,
  boardId,
  columnId,
  order: 0,
  title: "",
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
  ...patch,
});

const none = { files: [], comment: "" };

describe("a new card (TOD-105)", () => {
  const draft = card("new", "a", "a-c0");

  it("is empty until something is put in it: a column alone doesn't count", () => {
    expect(isEmptyNew(draft, draft, none)).toBe(true);
    expect(isEmptyNew(draft, { ...draft, columnId: "a-c1" }, none)).toBe(true);
    expect(isEmptyNew(draft, { ...draft, title: "Idée" }, none)).toBe(false);
  });

  it("is not empty with only a link, a claim, a file or a comment", () => {
    expect(isEmptyNew(draft, withLink(draft, "dependsOn", "x"), none)).toBe(false);
    expect(isEmptyNew(draft, { ...draft, claimedBy: { host: "PC", at: "1" } }, none)).toBe(false);
    expect(isEmptyNew(draft, draft, { files: [new File(["x"], "capture.png")], comment: "" })).toBe(false);
    expect(isEmptyNew(draft, draft, { files: [], comment: "Pour mémoire" })).toBe(false);
    expect(isEmptyNew(draft, draft, { files: [], comment: "   " })).toBe(true);
  });

  it("moved to another board, takes its columns, and keeps only the labels and priority it knows", () => {
    const b = board("b", ["Backlog", "À faire"], {
      labels: [{ id: "bug", name: "Bug", color: "#f00" }],
      priorities: [{ id: "urgent", name: "Urgent", color: "#f00" }],
    });
    const moved = onBoard({ ...draft, labels: ["bug", "a-only"], priority: "p1" }, b, 7);
    expect(moved.boardId).toBe("b");
    expect(moved.number).toBe(7);
    expect(moved.columnId).toBe("b-c0");
    expect(moved.labels).toEqual(["bug"]);
    expect(moved.priority).toBeNull();
    expect(onBoard({ ...draft, priority: "urgent" }, b, 7).priority).toBe("urgent");
  });

  it("lands with the board's next number, archived cards counted, at the bottom of its column", () => {
    const cards = [
      card("x", "b", "b-c0", { number: 4, order: 3 }),
      card("y", "b", "b-c0", { number: 9, order: 7, archivedAt: "2026-01-01" }),
      card("z", "b", "b-c1", { number: 2, order: 12 }),
    ];
    const saved = placed({ ...draft, boardId: "b", columnId: "b-c0" }, cards, null);
    expect(saved.number).toBe(10);
    expect(saved.order).toBe(4);
    // Still in the column it was opened for: the place given then.
    expect(placed({ ...draft, boardId: "b", columnId: "b-c0" }, cards, { columnId: "b-c0", order: 0.5 }).order).toBe(0.5);
    expect(placed({ ...draft, boardId: "b", columnId: "b-c1" }, cards, { columnId: "b-c0", order: 0.5 }).order).toBe(13);
    expect(placed(draft, [], null)).toMatchObject({ number: 1, order: 0 });
  });

  it("writes each link back on the other card, in its own direction", () => {
    const a = board("a", ["À faire"]);
    const other = card("o", "a", "a-c0");
    const blocked = card("k", "a", "a-c0");
    const index = indexCards([a], { a: [other, blocked] });
    const made = withLink(withLink(withLink(draft, "dependsOn", "o"), "blocks", "k"), "relatesTo", "gone");
    const back = linkedBack(made, index);
    expect(back.map((c) => [c.id, c.links])).toEqual([
      ["o", [{ type: "blocks", cardId: "new" }]],
      ["k", [{ type: "dependsOn", cardId: "new" }]],
    ]);
  });
});

describe("a title longer than a card's can be (TOD-181)", () => {
  it("keeps its start as the title and all of it in the description", () => {
    expect(fitTitle("Court")).toEqual({ title: "Court", description: "" });
    const long = "mot ".repeat(300);
    const { title, description } = fitTitle(long);
    expect(title.length).toBeLessThanOrEqual(LIMITS.title);
    expect(title.endsWith("mot…")).toBe(true);
    expect(description).toBe(long);
    expect(clipTitle("x".repeat(LIMITS.title))).toHaveLength(LIMITS.title);
    expect(clipTitle("x".repeat(LIMITS.title + 8))).toHaveLength(LIMITS.title);
  });
});
