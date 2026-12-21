import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { archivedNumber, cleanKey, currentRef, deriveKey, keyClashes, keyHolder, nextNumber, numberLeft, numbering, parseRef, refOf, refsIn, reservedKeys, settledKeys, withKey } from "./shortid";
import { boardProblem, cardProblem } from "./validate";

const card = (id: string, createdAt: string, number?: number) => ({ id, createdAt, number }) as Card;

describe("board keys", () => {
  it("comes from the name", () => {
    expect(deriveKey("Solaris", [])).toBe("SOL");
    expect(deriveKey("Énergie", [])).toBe("ENE");
    expect(deriveKey("Mon projet perso", [])).toBe("MPP");
    expect(deriveKey("42 choses", [])).toBe("T4C");
    expect(deriveKey("X", [])).toBe("XX");
  });

  it("stays unique across boards", () => {
    expect(deriveKey("Solaris", ["SOL"])).toBe("SOL2");
    expect(deriveKey("Solstice", ["sol", "SOL2"])).toBe("SOL3");
  });

  it("cleans what the user types", () => {
    expect(cleanKey(" nyx ")).toBe("NYX");
    expect(cleanKey("a-b")).toBe("AB");
    expect(cleanKey("1AB")).toBeNull();
    expect(cleanKey("TOOLONGKEY")).toBeNull();
  });
});

describe("a key of its own for each board (TOD-274)", () => {
  const b = (id: string, key: string | undefined, createdAt: string, archivedAt: string | null = null) =>
    ({ id, name: id === "a" ? "Tightscope" : "Test scope", key, createdAt, archivedAt }) as const;

  it("counts « ts » and « TS » as one key, and finds no clash among distinct keys", () => {
    expect(keyClashes([b("a", "TS", "2026-01-01"), b("b", "ts", "2026-02-01")])).toEqual([{ key: "TS", boards: ["a", "b"] }]);
    expect(keyClashes([b("a", "TS", "2026-01-01"), b("b", "TS2", "2026-02-01"), b("c", undefined, "2026-03-01"), b("d", "", "2026-03-01")])).toEqual([]);
  });

  it("lets the oldest board out of the trash keep a key two computers gave at once, the same on both", () => {
    const one = [b("b", "TS", "2026-02-01"), b("a", "TS", "2026-01-01")];
    const other = [...one].reverse();
    expect(keyClashes(one)).toEqual(keyClashes(other));
    expect(keyHolder(one, "ts")?.id).toBe("a");
    expect(settledKeys(one)).toEqual(new Map([["b", "TS2"]]));
    expect(settledKeys(other)).toEqual(new Map([["b", "TS2"]]));
    // A board in the trash never takes the key from one in use…
    expect(keyHolder([b("a", "TS", "2026-01-01", "2026-03-01"), b("b", "TS", "2026-02-01")], "TS")?.id).toBe("b");
    // …and keeps its own while nobody else uses it: it is not given a key, nor given away.
    expect(settledKeys([b("a", "TS", "2026-01-01", "2026-03-01"), b("b", "TS", "2026-02-01")])).toEqual(new Map());
    expect(settledKeys([b("a", "TS", "2026-01-01", "2026-03-01"), b("b", undefined, "2026-02-01")])).toEqual(new Map([["b", "TS2"]]));
  });

  it("gives a key to a board without one (made by hand, or imported), never one already taken", () => {
    expect(settledKeys([b("a", "TS", "2026-01-01"), b("b", undefined, "2026-02-01"), b("c", "", "2026-03-01")])).toEqual(
      new Map([["b", "TS2"], ["c", "TS3"]]),
    );
    expect(settledKeys([b("a", undefined, "2026-01-01", "2026-03-01")])).toEqual(new Map());
  });
});

describe("a board's former keys (TOD-277)", () => {
  const tight = { id: "t", name: "Tightscope", key: "TS", formerKeys: ["AS"], createdAt: "2026-01-01", archivedAt: null };

  it("keeps the key a board leaves, and drops it when the board takes it back", () => {
    expect(withKey({ key: "AS" }, "ts")).toEqual({ key: "TS", formerKeys: ["AS"] });
    expect(withKey({ key: "TS", formerKeys: ["AS"] }, "TX")).toEqual({ key: "TX", formerKeys: ["AS", "TS"] });
    expect(withKey({ key: "TS", formerKeys: ["AS"] }, "AS")).toEqual({ key: "AS", formerKeys: ["TS"] });
    expect(withKey({ key: "AS" }, "AS")).toEqual({ key: "AS" });
    expect(withKey({}, "NEW")).toEqual({ key: "NEW" });
  });

  it("reserves former keys for their board, never for the others, trash included", () => {
    const trashed = { id: "x", key: "OLD", formerKeys: ["OL"], archivedAt: "2026-02-01" };
    expect(reservedKeys([tight, trashed])).toEqual(["TS", "AS", "OLD", "OL"]);
    expect(reservedKeys([tight, trashed], "t")).toEqual(["OLD", "OL"]);
    expect(deriveKey("Astre", reservedKeys([tight]))).toBe("AST");
    expect(deriveKey("Aube scope", reservedKeys([tight]))).toBe("AS2");
    expect(settledKeys([tight, { id: "n", name: "Aube scope", key: undefined, createdAt: "2026-02-01", archivedAt: null }])).toEqual(new Map([["n", "AS2"]]));
  });

  it("leads an old short id to the board as it is now; a board's own key wins over another's former key", () => {
    expect(currentRef([tight], "as-30")).toBe("TS-30");
    expect(currentRef([tight], "TS-30")).toBe("TS-30");
    expect(currentRef([tight], "ZZ-1")).toBeNull();
    // Written by hand, or by an old version: the key is someone's own again.
    const now = { id: "a", name: "Astre", key: "AS", createdAt: "2026-03-01", archivedAt: null };
    expect(keyHolder([tight, now], "AS")?.id).toBe("a");
  });
});

describe("numbers gone to the archive (TOD-124)", () => {
  it("are never given again, even once the archived cards are no longer read", () => {
    const live = [{ number: 3 }, { number: 5 }];
    expect(nextNumber(live, 12)).toBe(13);
    expect(nextNumber([{ number: 20 }], 12)).toBe(21);
    expect(nextNumber([], undefined)).toBe(1);
    const fixes = numbering([{ id: "a", number: undefined, createdAt: "2026-01-01" } as unknown as Card], 12);
    expect(fixes[0].number).toBe(13);
  });

  it("keep the highest archived number, and never go down", () => {
    const cards = [
      { number: 4, archivedAt: "2026-12-01T00:00:00.000Z" },
      { number: 9, archivedAt: null },
      { number: 7, archivedAt: "2026-12-01T00:00:00.000Z" },
    ];
    expect(archivedNumber({}, cards)).toBe(7);
    expect(archivedNumber({ archivedNumber: 30 }, cards)).toBe(30);
    expect(archivedNumber({ archivedNumber: 30 }, [])).toBe(30);
  });

  it("are a whole number in board.json", () => {
    const board = { id: "b", name: "B", columns: [], labels: [], createdAt: "x", updatedAt: "x" };
    expect(boardProblem({ ...board, archivedNumber: 12 })).toBeNull();
    expect(boardProblem({ ...board, archivedNumber: 1.5 })).toMatchObject({ field: "archivedNumber" });
  });
});

describe("numbers", () => {
  it("continues after the highest, archived cards included", () => {
    expect(nextNumber([])).toBe(1);
    expect(nextNumber([{ number: 3 }, { number: 7 }, {}])).toBe(8);
  });

  it("numbers cards without one, oldest first, after the existing ones", () => {
    const fixes = numbering([card("b", "2026-01-02"), card("a", "2026-01-01"), card("c", "2026-01-03", 5)]);
    expect(fixes.map((f) => [f.card.id, f.number])).toEqual([["a", 6], ["b", 7]]);
  });

  it("gives a clash to the newer card, the same way everywhere", () => {
    const one = [card("x", "2026-01-01T10:00:00Z", 4), card("y", "2026-01-01T10:00:01Z", 4), card("z", "2026-01-01", 2)];
    const other = [...one].reverse();
    expect(numbering(one)).toEqual([{ card: one[1], number: 5 }]);
    expect(numbering(other).map((f) => [f.card.id, f.number])).toEqual([["y", 5]]);
    expect(numbering([card("a", "2026-01-01", 1), card("b", "2026-01-02", 2)])).toEqual([]);
  });
});

describe("refs", () => {
  it("formats, parses and finds them", () => {
    expect(refOf({ key: "SOL" }, { number: 42 })).toBe("SOL-42");
    expect(refOf({}, { number: 42 })).toBeNull();
    expect(parseRef(" sol-042 ")).toEqual({ key: "SOL", number: 42 });
    expect(parseRef("SOL 42")).toBeNull();
    expect(refsIn("Voir SOL-42, puis NYX-3 et SOL-42 ; pas e-mail-2 ni sol-1")).toEqual(["SOL-42", "NYX-3"]);
  });

  it("is checked when files are read", () => {
    expect(cardProblem({ id: "x", number: 3 })).toBeNull();
    expect(cardProblem({ id: "x", number: "3" })).toEqual({ code: "bad_field", field: "number" });
    expect(boardProblem({ id: "b", key: "SOL" })).toBeNull();
    expect(boardProblem({ id: "b", key: 1 })).toEqual({ code: "bad_field", field: "key" });
  });
});

describe("a card leaving for another board (TOD-228)", () => {
  it("leaves its number taken when it was the highest", () => {
    const cards = [{ id: "a", number: 40 }, { id: "b", number: 41 }];
    expect(numberLeft({}, cards[1]!, cards)).toBe(41);
    expect(numberLeft({}, cards[0]!, cards)).toBeNull();
    expect(numberLeft({ archivedNumber: 41 }, cards[1]!, cards)).toBeNull();
    expect(numberLeft({}, { id: "c" }, cards)).toBeNull();
  });
});
