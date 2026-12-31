import { describe, expect, it } from "vitest";
import type { Board, Card, HistoryEvent } from "../types";
import { claimsByAuthor, claimsEnded, percent, reworkOf } from "./rework";

const board = {
  id: "b",
  name: "Todoom",
  columns: [
    { id: "back", name: "Backlog" },
    { id: "todo", name: "À faire" },
    { id: "doing", name: "En cours" },
    { id: "mac", name: "Contrôle Mac", role: "review" },
    { id: "done", name: "Terminé" },
  ],
  labels: [
    { id: "bug", name: "Bug", color: "#f00" },
    { id: "ui", name: "UI", color: "#0f0" },
    { id: "none", name: "Sans carte", color: "#00f" },
  ],
} as unknown as Board;
const card = (id: string, labels: string[] = []) => ({ id, boardId: "b", columnId: "todo", labels, archivedAt: null }) as unknown as Card;
const ev = (at: string, field: HistoryEvent["field"], from: string | null, to: string | null): HistoryEvent => ({ at: `2026-12-${at}:00.000Z`, by: { host: "PC" }, field, from, to });
const FROM = "2026-12-01T00:00:00.000Z";

describe("cards sent back from review (TOD-335)", () => {
  const history: Record<string, HistoryEvent[]> = {
    // Sent back twice: one card.
    twice: [ev("02T08:00", "column", "En cours", "Contrôle Mac"), ev("02T09:00", "column", "Contrôle Mac", "À faire"), ev("03T08:00", "column", "En cours", "Contrôle Mac"), ev("03T09:00", "column", "Contrôle Mac", "En cours")],
    accepted: [ev("02T08:00", "column", "En cours", "Contrôle Mac"), ev("02T09:00", "column", "Contrôle Mac", "Terminé")],
    aside: [ev("02T08:00", "column", "En cours", "Contrôle Mac"), ev("02T09:00", "column", "Contrôle Mac", "Backlog")],
    never: [ev("02T08:00", "column", "À faire", "En cours"), ev("02T09:00", "column", "En cours", "À faire")],
    old: [{ ...ev("01T00:00", "column", "Contrôle Mac", "À faire"), at: "2026-11-30T23:00:00.000Z" }],
    // Reviewed before the period, sent back in it.
    late: [{ ...ev("01T00:00", "column", "En cours", "Contrôle Mac"), at: "2026-11-30T23:00:00.000Z" }, ev("01T08:00", "column", "Contrôle Mac", "À faire")],
  };
  const cards = [card("twice", ["bug", "ui"]), card("accepted", ["ui"]), card("aside"), card("never", ["none"]), card("old", ["none"]), card("late", ["bug"])];
  const r = reworkOf(board, cards, (id) => history[id] ?? [], FROM);

  it("counts each card once, by the role of its columns, in the period", () => {
    expect([r.reviewed, r.returned, percent(r)]).toEqual([4, 2, 50]);
    expect(percent({ reviewed: 0, returned: 0 })).toBeNull();
  });

  it("tells it by label, the most sent back first, those without a reviewed card left out", () => {
    expect(r.byLabel.map((l) => [l.label.id, l.reviewed, l.returned])).toEqual([["bug", 2, 2], ["ui", 2, 1]]);
  });
});

describe("how long a card stays claimed (TOD-335)", () => {
  const claude = "PC · Claude (one)";

  it("goes from the claim to its release, or to whoever took it over", () => {
    const history = [ev("02T08:00", "claimedBy", null, claude), ev("02T09:00", "column", "À faire", "En cours"), ev("02T10:00", "claimedBy", claude, "Mac"), ev("02T10:30", "claimedBy", "Mac", null), ev("03T08:00", "claimedBy", null, claude)];
    expect(claimsEnded(history, FROM)).toEqual([{ by: "PC · Claude", ms: 2 * 3_600_000 }, { by: "Mac", ms: 1_800_000 }]);
    // Ended before the period, or begun out of the history.
    expect(claimsEnded(history, "2026-12-02T10:15:00.000Z").map((c) => c.by)).toEqual(["Mac"]);
    expect(claimsEnded([ev("02T10:00", "claimedBy", claude, null)], FROM)).toEqual([]);
  });

  it("groups the conversations of one agent", () => {
    expect(claimsByAuthor([{ by: "Mac", ms: 1 }, { by: "PC · Claude", ms: 2 }, { by: "PC · Claude", ms: 3 }])).toEqual([{ by: "PC · Claude", times: [2, 3] }, { by: "Mac", times: [1] }]);
  });
});
