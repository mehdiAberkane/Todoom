import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Board, Card } from "../types";
import { rescheduled, spread } from "./calendar";
import { ringing } from "./notify";
import { successorOf } from "./recurring";
import { cardProblem, settingsProblem } from "./validate";
import { filterFor, forgetLocalViews, localViews, needsPage, viewCards, viewOf, viewRows, viewsFrom, type SavedView } from "./views";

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

  it("are read from the settings, what isn't known left out", () => {
    expect(viewsFrom([view, { id: "../x", name: "no" }, { id: "v2", name: "Later", roles: ["review", "new"], claim: "maybe", due: "someday", closed: 1 }])).toEqual([
      view,
      { id: "v2", name: "Later", boardId: null, query: "", labels: [], priorities: [], due: "", roles: ["review"] },
    ]);
    expect(viewsFrom("no")).toEqual([]);
    expect(settingsProblem({ savedViews: [view, { id: "v2", name: "Later", claim: "maybe" }] })).toBeNull();
    for (const bad of [{}, [{ id: "../x", name: "x" }], [view, view], [{ ...view, name: "" }]]) expect(settingsProblem({ savedViews: bad })).toEqual({ code: "bad_field", field: "savedViews" });
  });

  it("kept on this computer before are taken over once (TOD-329)", () => {
    localStorage.setItem("todoom-views", JSON.stringify([view]));
    expect(localViews()).toEqual([view]);
    forgetLocalViews();
    expect(localViews()).toEqual([]);
    expect(viewsFrom(JSON.parse(localStorage.getItem("todoom-views-moved")!))).toEqual([view]);
    // A second start doesn't lose the copy put aside.
    forgetLocalViews();
    expect(viewsFrom(JSON.parse(localStorage.getItem("todoom-views-moved")!))).toEqual([view]);
    localStorage.setItem("todoom-views", "{broken");
    expect(localViews()).toEqual([]);
  });

  it("show the work left, the most urgent first, unless asked for more (TOD-329)", () => {
    const at = { ...board("a"), columns: [{ id: "todo", name: "À faire" }, { id: "rev", name: "A verifier" }, { id: "done", name: "Terminé" }, { id: "off", name: "Abandonné" }] } as Board;
    const p1 = { priority: "p1" };
    const cards = {
      a: [
        card("low", { priority: "p3" }),
        card("none"),
        card("late", { ...p1, due: "2026-12-09" }),
        card("soon", { ...p1, due: "2026-12-08", claimedBy: { host: "PC", at: "" } }),
        card("rev", { ...p1, columnId: "rev" }),
        card("done", { ...p1, columnId: "done" }),
        card("off", { ...p1, columnId: "off" }),
        card("old", { ...p1, archivedAt: "2026-12-01" }),
      ],
      b: [card("other", { ...p1, boardId: "b", title: "Café crème" })],
    };
    const all: SavedView = { id: "v", name: "P1", boardId: null, query: "", labels: [], priorities: [], due: "" };
    const ids = (extra: Partial<SavedView> = {}, comments = {}) => viewRows({ ...all, ...extra }, [at, board("b")], cards, comments).map((r) => r.card.id);
    expect(ids()).toEqual(["soon", "late", "rev", "other", "low", "none"]);
    expect(ids({ priorities: ["P1"] })).toEqual(["soon", "late", "rev", "other"]);
    expect(ids({ priorities: ["P1"], closed: true }).sort()).toEqual(["done", "late", "off", "other", "rev", "soon"]);
    expect(ids({ roles: ["review", "done"] })).toEqual(["rev", "done"]);
    expect(ids({ claim: "taken" })).toEqual(["soon"]);
    expect(ids({ claim: "free", boardId: "b" })).toEqual(["other"]);
    // Words as the search finds them, in the comments too.
    expect(ids({ query: "creme cafe" })).toEqual(["other"]);
    expect(ids({ query: "relu" }, { low: [{ text: "Relu hier" }] })).toEqual(["low"]);
    expect([needsPage(all), needsPage({ ...all, claim: "free" }), needsPage({ ...all, roles: ["done"] })]).toEqual([false, true, true]);
  });

  it("keep the group they were made on (TOD-266)", () => {
    const grouped = viewOf("v3", "Lot", a, { query: "", labels: [], priorities: [], due: "", parent: "p" }, false);
    expect(filterFor(a, grouped).parent).toBe("p");
    expect(viewCards(a, [card("p"), card("in", { links: [{ type: "partOf", cardId: "p" }] }), card("out")], grouped).map((c) => c.id)).toEqual(["p", "in"]);
  });
});
