import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import type { Release, Review } from "./reviews";
import { projectSummaries, workColumns } from "./myWorkView";

const board = (id: string, order: number, extra: Partial<Board> = {}) =>
  ({
    id,
    name: id,
    order,
    labels: [],
    columns: [
      { id: `${id}-doing`, name: "En cours" },
      { id: `${id}-review`, name: "À vérifier" },
      { id: `${id}-failed`, name: "Echec" },
      { id: `${id}-done`, name: "Terminé" },
    ],
    ...extra,
  }) as Board;
const card = (id: string, b: string, column: string, updatedAt: string, extra: Partial<Card> = {}) =>
  ({ id, boardId: b, columnId: `${b}-${column}`, updatedAt, ...extra }) as Card;

const todoom = board("todoom", 1, { repo: "https://github.com/o/todoom" });
const ongaku = board("ongaku", 2);
const nyx = board("nyx", 3);
const cards = {
  todoom: [card("t1", "todoom", "doing", "2026-11-22T10:00:00Z"), card("t2", "todoom", "done", "2026-11-22T11:00:00Z")],
  ongaku: [card("o1", "ongaku", "doing", "2026-11-22T12:00:00Z"), card("o2", "ongaku", "review", "2026-11-21T09:00:00Z")],
  nyx: [card("n1", "nyx", "done", "2026-11-20T09:00:00Z"), card("n2", "nyx", "doing", "2026-11-20T09:00:00Z", { archivedAt: "x" })],
};

describe("the followed columns, every board mixed", () => {
  it("keeps the chosen order, latest change first, each card with its board", () => {
    const cols = workColumns([todoom, ongaku, nyx], cards, ["En cours", "A verifier"]);
    expect(cols.map((c) => c.name)).toEqual(["En cours", "À vérifier"]);
    expect(cols[0].items.map((i) => `${i.board.id}/${i.card.id}`)).toEqual(["ongaku/o1", "todoom/t1"]);
    expect(cols[1].items.map((i) => i.card.id)).toEqual(["o2"]);
  });

  it("shows only the boards picked, all when none is", () => {
    expect(workColumns([todoom, ongaku], cards, ["En cours"], new Set(["todoom"]))[0].items.map((i) => i.card.id)).toEqual(["t1"]);
    expect(workColumns([todoom, ongaku], cards, ["En cours"], new Set())[0].items).toHaveLength(2);
  });
});

describe("the summary per project", () => {
  const pr = (ci: Review["ci"]) => ({ ci }) as Review;

  it("waiting for me first, then active, then paused", () => {
    const s = projectSummaries([nyx, todoom, ongaku], cards, { "github:github.com/o/todoom": [pr("failure"), pr("success"), pr("running")] });
    expect(s.map((p) => [p.board.id, p.state])).toEqual([
      ["todoom", "attention"],
      ["ongaku", "attention"],
      ["nyx", "paused"],
    ]);
    expect(s[0]).toMatchObject({ doing: 1, review: 0, failed: 0, prs: { open: 3, failing: 1, running: 1, passing: 1 } });
    expect(s[1]).toMatchObject({ doing: 1, review: 1, prs: null });
  });

  it("is active with cards in progress or an open PR, nothing waiting", () => {
    const s = projectSummaries([todoom], { todoom: [] }, { "github:github.com/o/todoom": [pr("running")] });
    expect(s[0].state).toBe("active");
    expect(projectSummaries([todoom], { todoom: [] }, {})[0].state).toBe("paused");
  });

  it("shows the release: active while built, waiting for me when it failed, for a day (TOD-78)", () => {
    const now = Date.parse("2026-11-26T18:00:00Z");
    const release = (state: Release["state"], updatedAt = "2026-11-26T17:30:00Z"): Release => ({ tag: "v0.16.1", state, url: "u", startedAt: "2026-11-26T17:10:00Z", updatedAt });
    const of = (r: Release) => projectSummaries([todoom], { todoom: [] }, {}, { "github:github.com/o/todoom": r }, now)[0];
    expect(of(release("running"))).toMatchObject({ state: "active", release: { tag: "v0.16.1", state: "running" } });
    expect(of(release("failure")).state).toBe("attention");
    expect(of(release("success")).state).toBe("paused");
    expect(of(release("success", "2026-11-24T17:30:00Z")).release).toBeNull();
  });
});

describe("a column's chosen role passes before its name (TOD-229)", () => {
  const board = (columns: Board["columns"]): Board => ({ id: "r", name: "R", columns, labels: [], createdAt: "", updatedAt: "" });
  const card = (id: string, columnId: string) => ({ id, boardId: "r", columnId, title: id, links: [], checklist: [] }) as unknown as Card;

  it("counts « Recette » given the role review, and not « A verifier » given the role done", () => {
    const summary = (b: Board, cards: Card[]) => projectSummaries([b], { r: cards }, {})[0]!;
    const recette = summary(board([{ id: "p", name: "Prêt", role: "todo" }, { id: "x", name: "Recette", role: "review" }]), [card("1", "p"), card("2", "x")]);
    expect([recette.review, recette.doing, recette.state]).toEqual([1, 0, "attention"]);
    const closed = summary(board([{ id: "v", name: "A verifier", role: "done" }, { id: "e", name: "Echec" }]), [card("1", "v")]);
    expect([closed.review, closed.failed, closed.state]).toEqual([0, 0, "paused"]);
  });
});
