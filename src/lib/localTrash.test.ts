import { describe, expect, it } from "vitest";
import { clipLabel, isTrashName, isTrashPath, kindOfPaths, MAX_TRASH_BYTES, parseTrashEntry, trashExpiry, trashKindOf, trashName, trashToPrune } from "./localTrash";

const DAY = 24 * 3600 * 1000;

describe("the local trash's rules (TOD-260)", () => {
  it("names a deletion by its date, with no path in it", () => {
    const name = trashName(new Date(2026, 11, 21, 14, 3, 9), "k3x/9qa..");
    expect(name).toBe("2026-12-21_14-03-09_k3x9qa");
    expect(isTrashName(name)).toBe(true);
    expect(isTrashName("../x")).toBe(false);
    expect(isTrashName(".x")).toBe(false);
  });

  it("takes only paths under a board's folder", () => {
    for (const ok of ["boards/b1", "boards/b1/cards/c1.json", "boards/b1/attachments/c1/a1-plan v2.pdf"]) expect(isTrashPath(ok)).toBe(true);
    for (const no of ["settings.json", "boards", "boards/../x", "boards/b1/../../x", "boards/b1/.hidden", "boards/b1/a\\b", "/boards/b1", "boards/b1/"]) expect(isTrashPath(no)).toBe(false);
  });

  it("says what a path is, and of what board and card", () => {
    expect(trashKindOf("boards/b1")).toEqual({ kind: "board", boardId: "b1", cardId: null });
    expect(trashKindOf("boards/b1/cards/c1.json")).toEqual({ kind: "card", boardId: "b1", cardId: "c1" });
    expect(trashKindOf("boards/b1/archive/c1")).toEqual({ kind: "card", boardId: "b1", cardId: "c1" });
    expect(trashKindOf("boards/b1/attachments/c1/a1-x.png").kind).toBe("attachment");
    expect(trashKindOf("boards/b1/comments/c1/m1.json").kind).toBe("comment");
    expect(trashKindOf("boards/b1/history/c1").kind).toBe("files");
    expect(kindOfPaths(["boards/b1/cards/c1.json", "boards/b1/comments/c1"])).toBe("card");
    expect(kindOfPaths(["boards/b1/attachments/c1/a.png", "boards/b1/attachments/c1/a.json"])).toBe("attachment");
  });

  it("reads entry.json back, and refuses one that would write elsewhere", () => {
    const entry = { kind: "card", label: "TOD-1  « x »", boardId: "b1", cardId: "c1", deletedAt: "2026-12-21T10:00:00.000Z", by: { host: "PC", agent: "Claude" }, paths: ["boards/b1/cards/c1.json"], size: 3 };
    expect(parseTrashEntry("n1", JSON.stringify(entry))).toMatchObject({ name: "n1", label: "TOD-1 « x »", by: { host: "PC", agent: "Claude" } });
    expect(parseTrashEntry("n1", JSON.stringify({ ...entry, paths: ["../settings.json"] }))).toBeNull();
    expect(parseTrashEntry("n1", JSON.stringify({ ...entry, deletedAt: "hier" }))).toBeNull();
    expect(parseTrashEntry("../n", JSON.stringify(entry))).toBeNull();
    expect(parseTrashEntry("n1", "{")).toBeNull();
    expect(clipLabel("a".repeat(300))).toHaveLength(200);
  });

  it("drops what is past 30 days, then the oldest past the size limit, never the latest", () => {
    const now = Date.parse("2026-12-21T12:00:00.000Z");
    const at = (days: number) => new Date(now - days * DAY).toISOString();
    const entries = [
      { name: "a", deletedAt: at(40), size: 10 },
      { name: "b", deletedAt: at(20), size: 10 },
      { name: "c", deletedAt: at(1), size: 10 },
    ];
    expect(trashToPrune(entries, now)).toEqual(["a"]);
    expect(trashToPrune(entries, now, 15)).toEqual(["b", "a"]);
    expect(trashToPrune([{ name: "z", deletedAt: at(40), size: MAX_TRASH_BYTES * 2 }], now)).toEqual([]);
    expect(trashExpiry(at(1)).toISOString()).toBe(new Date(now + 29 * DAY).toISOString());
  });
});
