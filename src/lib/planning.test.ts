import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Board, Card } from "../types";
import { rescheduled, spread } from "./calendar";
import { ringing } from "./notify";
import { successorOf } from "./recurring";
import { cardProblem } from "./validate";
import { filterFor, loadViews, saveViews, viewCards, viewOf } from "./views";

const board = (id: string, labels: [string, string][] = []): Board =>
  ({ id, name: id, key: id.toUpperCase(), columns: [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé" }], labels: labels.map(([i, name]) => ({ id: i, name, color: "#fff" })), createdAt: "", updatedAt: "", archivedAt: null }) as Board;
const card = (id: string, extra: Partial<Card> = {}): Card =>
  ({ id, boardId: "a", columnId: "todo", order: 0, title: id, description: "", labels: [], priority: null, due: null, checklist: [], links: [], branch: null, mergeRequest: null, claimedBy: null, archivedAt: null, createdAt: "", updatedAt: "", ...extra }) as Card;

describe("start, estimate and reminder of a card", () => {
  it("are checked when read", () => {
    expect(cardProblem(card("c", { start: "2026-12-01", estimate: 2.5, remindAt: "2026-12-01T09:00" }))).toBeNull();
    for (const bad of [{ start: "demain" }, { estimate: -1 }, { estimate: 1e9 }, { remindAt: "2026-12-01T25:00" }]) expect(cardProblem(card("c", bad as Partial<Card>))).not.toBeNull();
  });

  it("spread a started card over its days, and move its start with its due date", () => {
    const c = card("c", { start: "2026-12-07", due: "2026-12-09" });
    const days = spread([{ card: c, board: board("a"), due: c.due! }], "2026-12-01", "2026-12-31");
    expect([...days.keys()]).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(days.get("2026-12-08")![0].before).toBe(true);
    expect(days.get("2026-12-09")![0].before).toBe(false);
    expect(rescheduled(c, "2026-12-11")).toMatchObject({ start: "2026-12-09", due: "2026-12-11" });
    expect(rescheduled(card("d", { due: "2026-12-09" }), "2026-12-10").start).toBeUndefined();
  });

  it("ring once the time has come, not for a finished card nor a week later", () => {
    const data = { boards: [board("a")], cards: { a: [card("c", { remindAt: "2026-12-08T09:00" }), card("d", { remindAt: "2026-12-08T09:00", columnId: "done" })] } };
    expect(ringing(data, new Date("2026-12-08T08:59"))).toEqual([]);
    expect(ringing(data, new Date("2026-12-08T09:00")).map((r) => r.key)).toEqual(["c@2026-12-08T09:00"]);
    expect(ringing(data, new Date("2026-12-20T09:00"))).toEqual([]);
  });

  it("are not carried to a routine's next card, but the estimate is", () => {
    const c = card("c", { start: "2026-12-07", remindAt: "2026-12-07T09:00", estimate: 3, due: "2026-12-08", repeat: { every: "week" } });
    expect(successorOf(c, board("a"), "2026-12-08", 0)).toMatchObject({ start: null, remindAt: null, estimate: 3 });
  });
});

describe("saved views", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  });
  const a = board("a", [["l1", "Sécurité"]]);
  const b = board("b", [["x9", "securite"]]);
  const view = viewOf("v1", "Sécurité", a, { query: "", labels: ["l1"], priorities: [], due: "" }, true);

  it("keep labels by name, found again on each board", () => {
    expect(view).toMatchObject({ boardId: null, labels: ["Sécurité"] });
    expect(filterFor(b, view).labels).toEqual(["x9"]);
    expect(viewCards(b, [card("c", { labels: ["x9"] }), card("d")], view).map((c) => c.id)).toEqual(["c"]);
    // A board without the label shows nothing, rather than everything.
    expect(viewCards(board("c"), [card("e")], view)).toEqual([]);
  });

  it("are read back, and a damaged list is empty", () => {
    saveViews([view]);
    expect(loadViews()).toEqual([view]);
    localStorage.setItem("todoom-views", "{broken");
    expect(loadViews()).toEqual([]);
  });
});
