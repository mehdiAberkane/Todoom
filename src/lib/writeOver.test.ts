import { describe, expect, it } from "vitest";
import { threeWay, writeOver } from "./writeOver";

const disk = (file: object) => {
  let content = JSON.stringify(file);
  return {
    read: () => JSON.parse(content),
    write: async (_path: string, next: string, expected?: string) => {
      if (expected !== undefined && JSON.parse(content).updatedAt !== expected) return content;
      content = next;
      return null;
    },
  };
};

const base = { id: "c", columnId: "todo", title: "Carte", branch: null, claimedBy: null, updatedAt: "2026-01-01T00:00:00.000Z" };
const moved = { ...base, columnId: "doing", updatedAt: "2026-01-03T00:00:00.000Z" };

describe("a card changed on disk, then moved in the app before reloading (TOD-154)", () => {
  it("keeps the new column and the agent's fields", async () => {
    const backend = disk({ ...base, claimedBy: { host: "PC", at: "x" }, branch: "feat/x", updatedAt: "2026-01-02T00:00:00.000Z" });
    expect(await writeOver(backend, "p", JSON.stringify(moved), JSON.stringify(base))).toBe(true);
    expect(backend.read()).toMatchObject({ columnId: "doing", branch: "feat/x", claimedBy: { host: "PC" } });
    expect(backend.read().updatedAt > "2026-01-03T00:00:00.000Z").toBe(true);
  });

  it("writes as it is when nothing changed, or when there is nothing to compare with", async () => {
    const backend = disk(base);
    expect(await writeOver(backend, "p", JSON.stringify(moved), JSON.stringify(base))).toBe(false);
    expect(backend.read()).toEqual(moved);
    expect(await writeOver(backend, "p", JSON.stringify(base))).toBe(false);
    expect(backend.read()).toEqual(base);
  });

  it("applies only what was changed, removals included", () => {
    expect(threeWay({ a: 1, b: 2, c: 3 }, { a: 1, c: 4 }, { a: 9, b: 2, c: 3, d: 5 })).toEqual({ a: 9, c: 4, d: 5 });
  });
});
