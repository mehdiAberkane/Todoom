import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { addManual, byAgent, estimateGap, estimateGapByLabel, formatSpent, isRunning, removeEntry, runningElsewhere, spentMs, startTimer, stopTimer, timeCsv, timerStarted } from "./timeTracking";
import { cardProblem } from "./validate";
import { setLang } from "./i18n";

const board: Board = { id: "b", name: "Todoom", key: "TOD", columns: [{ id: "c", name: "À faire" }], labels: [{ id: "l", name: "Bug", color: "#f00" }], createdAt: "", updatedAt: "" };
const card = (id: string, patch: Partial<Card> = {}): Card => ({
  id, number: 1, boardId: "b", columnId: "c", order: 0, title: id, description: "", labels: [], priority: null, due: null, checklist: [], links: [],
  branch: null, mergeRequest: null, claimedBy: null, archivedAt: null, createdAt: "", updatedAt: "", ...patch,
});
const me = { host: "PC" };
const claude = { host: "PC", agent: "Claude" };
const at = (hhmm: string) => new Date(`2026-12-21T${hhmm}:00`);

describe("time worked on a card (TOD-267)", () => {
  it("starts, counts while running, stops, and keeps the card's format", () => {
    let c = startTimer(card("a"), me, at("09:00"));
    expect(isRunning(c)).toBe(true);
    expect(startTimer(c, me, at("09:10"))).toBe(c);
    expect(spentMs(c, at("09:30").getTime())).toBe(30 * 60_000);
    c = stopTimer(c, me, at("10:15"));
    expect(isRunning(c)).toBe(false);
    expect(spentMs(c, at("23:00").getTime())).toBe(75 * 60_000);
    expect(cardProblem(c)).toBeNull();
    expect(stopTimer(c, me, at("11:00"))).toBe(c);
  });

  it("drops a timer stopped under a minute, and keeps an agent's time apart", () => {
    const quick = stopTimer(startTimer(card("a"), me, at("09:00")), me, new Date(at("09:00").getTime() + 20_000));
    expect(quick.time).toBeUndefined();
    let c = stopTimer(startTimer(card("a"), claude, at("09:00")), claude, at("09:40"));
    c = addManual(c, me, 20, at("12:00"))!;
    expect(spentMs(c)).toBe(60 * 60_000);
    expect(spentMs(c, Date.now(), byAgent)).toBe(40 * 60_000);
    // One timer per writer: the user's doesn't stop the agent's.
    const both = startTimer(startTimer(card("b"), claude, at("09:00")), me, at("09:05"));
    expect(stopTimer(both, me, at("09:30")).time?.filter((e) => !e.end).map((e) => e.by.agent)).toEqual(["Claude"]);
  });

  it("finds the other timers to stop: one at a time", () => {
    const a = startTimer(card("a"), me, at("09:00"));
    const b = startTimer(card("b"), claude, at("09:00"));
    expect(runningElsewhere([a, b, card("c")], me, "c").map((x) => x.id)).toEqual(["a"]);
    expect(runningElsewhere([a], me, "a")).toEqual([]);
  });

  it("gives the cards to write when a timer starts: the other one stopped, this one started", () => {
    const a = startTimer(card("a"), me, at("09:00"));
    const written = timerStarted([a, card("b")], card("b"), me, at("10:00"));
    expect(written.map((c) => [c.id, isRunning(c)])).toEqual([["a", false], ["b", true]]);
    expect(timerStarted([a], a, me, at("10:00"))).toEqual([]);
  });

  it("takes 1 to 1440 minutes by hand, and removes a stretch", () => {
    expect(addManual(card("a"), me, 0)).toBeNull();
    expect(addManual(card("a"), me, 1441)).toBeNull();
    expect(addManual(card("a"), me, Number.NaN)).toBeNull();
    const c = addManual(card("a"), me, 90)!;
    expect(c.time?.[0].manual).toBe(true);
    expect(removeEntry(c, c.time![0].id).time).toBeUndefined();
  });

  it("says the time in hours and minutes", () => {
    expect(formatSpent(25 * 60_000)).toMatch(/^25 min$/);
    expect(formatSpent(125 * 60_000)).toMatch(/^2 h 05$/);
  });

  it("works out the gap to the estimate, per board and per label", () => {
    const over = addManual(card("a", { estimate: 1, labels: ["l"] }), me, 120)!;
    const under = addManual(card("b", { estimate: 3 }), me, 60)!;
    expect(estimateGap([over, under, card("c", { estimate: 2 })])).toEqual({ hours: -0.5, cards: 2 });
    expect(estimateGap([card("c")])).toBeNull();
    expect(estimateGapByLabel(board, [over, under])).toMatchObject([{ label: { name: "Bug" }, hours: 1, cards: 1 }]);
  });

  it("exports the stretches of a period as CSV, formulas defused", () => {
    let c = addManual(card("a", { title: "=HYPERLINK(1)", labels: ["l"] }), me, 30, at("10:00"))!;
    c = stopTimer(startTimer(c, claude, at("14:00")), claude, at("15:00"));
    const old = addManual(card("b"), me, 30, new Date("2026-11-01T10:00:00"))!;
    const csv = timeCsv([{ board, cards: [c, old] }], "2026-12-01", "2026-12-31", ";");
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("2026-12-21;Todoom;TOD-1;'=HYPERLINK(1);Bug");
    expect(lines[1]).toContain(";30;");
    expect(lines[2]).toContain("Claude (PC)");
    // In English too, where the clock shown (« 02:00 PM ») would sort before « 10:00 AM ».
    setLang("en");
    try {
      expect(timeCsv([{ board, cards: [c] }], "2026-12-01", "2026-12-31", ";").trim().split("\r\n")[1]).toContain(";30;");
    } finally {
      setLang("fr");
    }
  });
});
