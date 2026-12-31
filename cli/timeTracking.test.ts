import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
let dir: string;
let me: Store;
let agent: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-time-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }));
  me = new Store(dir, identity("cli", ""), { dir });
  agent = new Store(dir, identity("mcp", "Claude"), { dir });
  me.createMany("Todoom", [{ title: "Une" }, { title: "Deux" }]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("time worked, through the command (TOD-267)", () => {
  it("runs one timer at a time per writer, the agent's apart from the user's", () => {
    expect(me.timer("TOD-1", "start").time).toMatchObject({ running: true });
    agent.timer("TOD-1", "start");
    me.timer("TOD-2", "start");
    // Mine moved to TOD-2 (a timer under a minute is dropped); the agent's still runs on TOD-1.
    const one = me.detail(me.card("TOD-1").card, me.board("Todoom"));
    expect(one.timeEntries?.map((e) => e.by.agent ?? "user")).toEqual(["Claude"]);
    expect(me.card("TOD-2").card.time?.filter((e) => !e.end)).toHaveLength(1);
    agent.timer("TOD-1", "stop");
    expect(me.card("TOD-1").card.time).toBeUndefined();
  });

  it("adds and removes minutes by hand, refuses a wrong length, and reports a period as CSV", () => {
    const view = agent.addTime("TOD-1", 45);
    expect(view.time).toEqual({ minutes: 45, agentMinutes: 45, running: false });
    me.addTime("TOD-1", 15);
    expect(() => me.addTime("TOD-1", 0)).toThrow(/Durée refusée/);
    const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    // Time counts on the day it began: just after midnight, the 45 minutes began the day before (an hour leaves a margin).
    const csv = me.timeReport(day(new Date(Date.now() - 60 * 60_000)), day(new Date()), ["Todoom"]);
    expect(csv.trim().split("\r\n")).toHaveLength(3);
    expect(csv).toContain("Claude");
    expect(me.timeReport("2020-01-01", "2020-01-31")).not.toContain("TOD-1");
    expect(() => me.timeReport("2026-02-01", "2026-01-01")).toThrow(/Période vide/);
    const entry = me.card("TOD-1").card.time![0].id;
    expect(me.removeTime("TOD-1", entry).time).toMatchObject({ minutes: 15 });
    expect(() => me.removeTime("TOD-1", "nope")).toThrow(/introuvable/);
  });
});
