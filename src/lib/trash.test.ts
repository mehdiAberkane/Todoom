import { describe, expect, it } from "vitest";
import type { Board } from "../types";
import { expiredBoards, noteTrashed } from "./trash";
import { parseName, snapshotName } from "./snapshots";

const board = (id: string, archivedAt: string | null) => ({ id, name: id, columns: [], labels: [], archivedAt, updatedAt: "1" }) as unknown as Board;
const now = Date.parse("2027-01-31T12:00:00Z");

describe("the trash's purge (TOD-218)", () => {
  it("leaves a board whose trash date is backdated in the file, until this computer saw it there 30 days", () => {
    const backdated = board("b1", "2020-01-01T00:00:00Z");
    // First seen in the trash here today: not purged, whatever the file says.
    const seen = noteTrashed([backdated], {}, new Date(now));
    expect(expiredBoards([backdated], now, seen)).toEqual([]);
    expect(expiredBoards([backdated], now + 29 * 86_400_000, seen)).toEqual([]);
    expect(expiredBoards([backdated], now + 30 * 86_400_000, seen).map((b) => b.id)).toEqual(["b1"]);
    // Without what this computer saw, the file's date alone (the command's listing).
    expect(expiredBoards([backdated], now).map((b) => b.id)).toEqual(["b1"]);
  });

  it("needs both: trashed 30 days ago in the file, and seen that long here", () => {
    const recent = board("b2", "2027-01-30T00:00:00Z");
    expect(expiredBoards([recent], now, { b2: "2026-01-01T00:00:00Z" })).toEqual([]);
    expect(expiredBoards([board("b3", "pas une date")], now, { b3: "2026-01-01T00:00:00Z" })).toEqual([]);
  });

  it("keeps the first date seen, forgets a board restored, and mends a broken date", () => {
    const seen = noteTrashed([board("b1", "x"), board("b2", null), board("b3", "x")], { b1: "2026-12-01T00:00:00.000Z", b2: "2026-12-01T00:00:00.000Z", b3: "abîmé" }, new Date(now));
    expect(seen).toEqual({ b1: "2026-12-01T00:00:00.000Z", b3: new Date(now).toISOString() });
  });

  it("names the snapshot made before", () => {
    expect(parseName(snapshotName("before-purge", new Date(2027, 0, 31, 9, 5, 0)))).toEqual({ kind: "before-purge", day: "2027-01-31", time: "09:05" });
  });
});
