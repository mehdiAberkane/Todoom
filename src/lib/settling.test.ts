import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { dueForArchive } from "./autoArchive";
import { createSettler, SETTLE_GAP_MS, SETTLE_MS } from "./settling";

const MINUTE = 60_000;
const t0 = Date.parse("2026-12-13T08:00:00Z");
const item = (id: string, updatedAt = "2026-11-01T10:00:00Z") => ({ id, updatedAt });
const self = <T>(x: T) => x;

describe("what the app writes by itself waits for Drive (TOD-195)", () => {
  it("nothing at the first look, then once unchanged for a few minutes", () => {
    const s = createSettler();
    const looks = [0, 1, 2, 3].map((m) => s.ready("archive", [item("a")], self, undefined, t0 + m * MINUTE).length);
    expect(looks).toEqual([0, 0, 0, 1]);
    expect(s.busy()).toBe(false);
  });

  it("starts over after a change, or after a sleep", () => {
    const s = createSettler();
    s.ready("archive", [item("a")], self, undefined, t0);
    expect(s.ready("archive", [item("a", "2026-12-13T08:01:00Z")], self, undefined, t0 + SETTLE_MS)).toEqual([]);
    expect(s.ready("archive", [item("a", "2026-12-13T08:01:00Z")], self, undefined, t0 + SETTLE_MS + SETTLE_GAP_MS + 1)).toEqual([]);
    expect(s.busy()).toBe(true);
  });

  it("forgets what is no longer to be done, and keeps each kind apart", () => {
    const s = createSettler();
    s.ready("archive", [item("a")], self, undefined, t0);
    expect(s.ready("repeat", [item("a")], self, undefined, t0 + SETTLE_MS)).toEqual([]);
    s.ready("archive", [], self, undefined, t0 + SETTLE_MS);
    expect(s.ready("archive", [item("a")], self, undefined, t0 + SETTLE_MS + MINUTE)).toEqual([]);
  });

  it("at once for what the user just did here", () => {
    const s = createSettler();
    expect(s.ready("repeat", [item("a"), item("b")], self, (x) => x.id === "b", t0)).toEqual([item("b")]);
  });

  it("doesn't archive a card the other computer took out of « Terminé », brought late by Drive", () => {
    const board = { id: "b", name: "B", columns: [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé", archiveAfter: 14 }], labels: [] } as unknown as Board;
    const old = { id: "a", boardId: "b", columnId: "done", order: 0, title: "a", createdAt: "2026-11-01T10:00:00Z", updatedAt: "2026-11-01T10:00:00Z", claimedBy: null, archivedAt: null } as unknown as Card;
    const reopened = { ...old, columnId: "todo", updatedAt: "2026-12-13T07:50:00Z" };
    const look = (s: ReturnType<typeof createSettler>, copy: Card, now: number) => s.ready("archive", dueForArchive(board, [copy], () => [], now), self, undefined, now).map((c) => c.id);

    const late = createSettler();
    expect(look(late, old, t0)).toEqual([]);
    expect([1, 2, 3, 4].flatMap((m) => look(late, reopened, t0 + m * MINUTE))).toEqual([]);
    // Nobody changed it: archived all the same, a little later.
    const alone = createSettler();
    expect([0, 1, 2, 3].flatMap((m) => look(alone, old, t0 + m * MINUTE))).toEqual(["a"]);
  });
});
