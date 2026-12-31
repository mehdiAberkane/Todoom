import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Board, Card } from "../types";
import { formatBytes, mostDone, recordSize, SIZE_BOUND, sizeAgo, statsOf, receiveMs } from "./loadStats";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
});

const board = (id: string, archivedAt: string | null = null): Board => ({ id, name: id.toUpperCase(), columns: [{ id: `${id}-todo`, name: "À faire" }, { id: `${id}-done`, name: "Terminé" }], labels: [], createdAt: "", updatedAt: "", archivedAt });
const card = (boardId: string, done: boolean, archivedAt: string | null = null) =>
  ({ id: Math.random().toString(36).slice(2), boardId, columnId: `${boardId}-${done ? "done" : "todo"}`, archivedAt }) as Card;

describe("the last load's figures (TOD-262)", () => {
  it("adds up the files and their UTF-8 size, by board, biggest first", () => {
    const stats = statsOf(
      [
        { path: "boards/a/board.json", content: "x".repeat(10) },
        { path: "boards/b/cards/c.json", content: "é".repeat(10) },
        { path: "settings.json", content: "{}" },
      ],
      12.4,
      { listed: 3, listingMs: 1, totalMs: 4, read: 1, cached: 2 },
      new Date("2026-12-21T10:00:00Z"),
    );
    expect(stats).toMatchObject({ files: 3, bytes: 32, receivedMs: 12, server: { cached: 2 } });
    expect(stats.boards.map((b) => [b.id, b.bytes])).toEqual([["b", 20], ["a", 10], ["", 2]]);
    expect(statsOf([], 0).server).toBeUndefined();
  });

  it("keeps one size a day and finds the one of a week ago", () => {
    recordSize({ bytes: 100, files: 1 }, new Date("2026-12-01T10:00:00"));
    recordSize({ bytes: 200, files: 2 }, new Date("2026-12-10T10:00:00"));
    recordSize({ bytes: 250, files: 2 }, new Date("2026-12-10T18:00:00"));
    recordSize({ bytes: 300, files: 3 }, new Date("2026-12-21T10:00:00"));
    expect(sizeAgo(7, new Date("2026-12-21T12:00:00"))).toMatchObject({ day: "2026-12-10", bytes: 250 });
    expect(sizeAgo(30, new Date("2026-12-21T12:00:00"))).toBeNull();
    localStorage.setItem("todoom-folder-size", "{");
    expect(sizeAgo(1)).toBeNull();
  });

  it("names the boards keeping the most finished cards, and writes sizes", () => {
    const cards = { a: [card("a", true), card("a", true), card("a", false), card("a", true, "x")], b: [card("b", true)], c: [card("c", true)] };
    expect(mostDone([board("a"), board("b"), board("c", "2026"), board("d")], cards).map((d) => [d.board.id, d.done])).toEqual([["a", 2], ["b", 1]]);
    expect(formatBytes(SIZE_BOUND)).toBe("20 Mo");
    expect(formatBytes(1536, "en")).toBe("2 KB");
    expect(formatBytes(10)).toBe("1 ko");
  });

  it("counts the time the files took to reach the page without the folder's own (TOD-316)", () => {
    const server = { listed: 1, listingMs: 80, totalMs: 120, read: 0, cached: 1 };
    expect(receiveMs({ receivedMs: 165, server })).toBe(45);
    expect(receiveMs({ receivedMs: 100, server })).toBe(0);
    expect(receiveMs({ receivedMs: 100 })).toBeNull();
  });
});
