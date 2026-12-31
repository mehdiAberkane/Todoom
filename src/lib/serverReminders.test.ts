import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { pushesFor, readMemory } from "./serverReminders";

const board = { id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé" }], labels: [], createdAt: "", updatedAt: "" } as Board;
const card = (id: string, more: Partial<Card>) => ({ id, number: Number(id.slice(1)), boardId: "b", columnId: "todo", title: `Carte ${id}`, labels: [], links: [], archivedAt: null, ...more }) as Card;
const at = (s: string) => new Date(`2026-12-21T${s}:00`);

describe("reminders sent by the server (TOD-264)", () => {
  it("notes what already rang on the first start, then sends each new reminder once", () => {
    const data = { boards: [board], cards: { b: [card("c1", { remindAt: "2026-12-21T07:00" }), card("c2", { remindAt: "2026-12-21T10:00" })] } };
    const first = pushesFor(data, at("09:00"), null, 23);
    expect(first.notices).toEqual([]);
    expect(pushesFor(data, at("09:30"), first.memory, 23).notices).toEqual([]);
    const rang = pushesFor(data, at("10:01"), first.memory, 23);
    expect(rang.notices).toHaveLength(1);
    expect(rang.notices[0]).toMatchObject({ tone: "remind", body: "TOD-2 · Carte c2\nTodoom" });
    expect(pushesFor(data, at("10:02"), rang.memory, 23).notices).toEqual([]);
    // A new time rings again; a finished card doesn't.
    data.cards.b[1] = { ...data.cards.b[1], remindAt: "2026-12-21T11:00" };
    expect(pushesFor(data, at("11:00"), rang.memory, 23).notices).toHaveLength(1);
    data.cards.b[1] = { ...data.cards.b[1], remindAt: "2026-12-21T12:00", columnId: "done" };
    expect(pushesFor(data, at("12:00"), rang.memory, 23).notices).toEqual([]);
  });

  it("sends the cards due today once a day, from the hour given", () => {
    const data = { boards: [board], cards: { b: [card("c1", { due: "2026-12-21" }), card("c2", { due: "2026-12-22" })] } };
    const memory = { rung: [], due: null };
    expect(pushesFor(data, at("07:59"), memory, 8).notices).toEqual([]);
    const sent = pushesFor(data, at("08:00"), memory, 8);
    expect(sent.notices).toEqual([expect.objectContaining({ tone: "due", body: "TOD-1 · Carte c1\nTodoom" })]);
    expect(pushesFor(data, at("15:00"), sent.memory, 8).notices).toEqual([]);
    expect(pushesFor(data, new Date("2026-12-22T09:00:00"), sent.memory, 8).notices).toHaveLength(1);
  });

  it("reads back only a memory it wrote", () => {
    expect(readMemory({ rung: ["a@x"], due: { day: "2026-12-21", ids: ["c1", 3] } })).toEqual({ rung: ["a@x"], due: { day: "2026-12-21", ids: ["c1"] } });
    expect(readMemory({ rung: "x" })).toBeNull();
    expect(readMemory(null)).toBeNull();
  });
});

describe("cards handed back, sent by the server (TOD-333)", () => {
  const mac = { ...board, columns: [...board.columns, { id: "rev", name: "Contrôle Mac", role: "review" }, { id: "ko", name: "Echec" }] } as Board;
  const now = at("10:00");
  const on = (id: string, columnId: string, more: Partial<Card> = {}) => card(id, { columnId, updatedAt: at("09:59").toISOString(), ...more });
  const look = (cards: Card[], memory: Parameters<typeof pushesFor>[2]) => pushesFor({ boards: [mac], cards: { b: cards } }, now, memory, 23);

  it("says nothing of those already there at the first start, nor after an update of the server", () => {
    const first = look([on("c1", "rev")], null);
    expect(first.notices).toEqual([]);
    expect(look([on("c1", "rev")], { rung: [], due: null }).notices).toEqual([]);
  });

  it("sends each arrival once, by the column's role, with the board and the short id", () => {
    const first = look([on("c1", "todo"), on("c2", "rev")], null);
    const arrived = look([on("c1", "rev"), on("c2", "rev")], first.memory);
    expect(arrived.notices).toEqual([expect.objectContaining({ tone: "arrived", body: "TOD-1 · Carte c1\nTodoom", card: { boardId: "b", cardId: "c1" } })]);
    expect(look([on("c1", "rev"), on("c2", "rev")], arrived.memory).notices).toEqual([]);
    // Taken back, then handed back again: a new arrival. From one such column to another too.
    const back = look([on("c1", "todo"), on("c2", "ko")], arrived.memory);
    expect(back.notices.map((n) => n.card?.cardId)).toEqual(["c2"]);
    expect(look([on("c1", "rev"), on("c2", "ko")], back.memory).notices).toHaveLength(1);
  });

  it("groups several, and leaves out what isn't an arrival", () => {
    const none = look([], null).memory;
    expect(look(["c1", "c2", "c3", "c4"].map((id) => on(id, "rev")), none).notices).toHaveLength(1);
    // An old card Drive brought late.
    expect(look([on("c5", "rev", { updatedAt: "2026-12-01T00:00:00Z" })], none).notices).toEqual([]);
    // Hidden for one look, then there again.
    const seen = look([on("c1", "rev")], none).memory;
    expect(look([on("c1", "rev")], look([], seen).memory).notices).toEqual([]);
  });

  it("keeps what waits in the server's file", () => {
    const { memory } = look([on("c1", "rev")], null);
    expect(readMemory(JSON.parse(JSON.stringify(memory)))).toEqual(memory);
    expect(readMemory({ rung: [], due: null })?.waiting).toBeUndefined();
  });
});
