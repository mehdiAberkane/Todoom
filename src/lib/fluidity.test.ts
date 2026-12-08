// What lets a large board stay fluid (TOD-158): unchanged things stay the same objects.
import { describe, expect, it } from "vitest";
import { textCache } from "./lru";
import { sameItems } from "./same";
import { searchCards } from "./search";
import { parse } from "./store";

const at = "2026-01-01T00:00:00.000Z";
const board = { path: "boards/b/board.json", content: JSON.stringify({ id: "b", name: "B", key: "SOL", columns: [{ id: "c", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }) };
const card = (id: string, title: string) => ({
  path: `boards/b/cards/${id}.json`,
  content: JSON.stringify({ id, boardId: "b", columnId: "c", order: 1, number: Number(id.slice(1)), title, createdAt: at, updatedAt: at }),
});

describe("reading the folder again", () => {
  it("gives the same objects for the files that didn't change", () => {
    const first = parse([board, card("k1", "Un"), card("k2", "Deux")]);
    const second = parse([board, card("k1", "Un"), card("k2", "Changée")]);
    expect(second.boards[0]).toBe(first.boards[0]);
    expect(second.cards.b[0]).toBe(first.cards.b[0]);
    expect(second.cards.b[1]).not.toBe(first.cards.b[1]);
    expect(second.cards.b[1].title).toBe("Changée");
  });

  it("still checks a file whose content changed", () => {
    parse([board, card("k3", "Bonne")]);
    const broken = parse([board, { path: "boards/b/cards/k3.json", content: "{" }]);
    expect(broken.cards.b).toEqual([]);
    expect(broken.issues).toHaveLength(1);
  });
});

describe("search", () => {
  it("finds the new text of a card that changed, and by its new number", () => {
    const find = (q: string, title: string) => {
      const data = parse([board, card("k4", title)]);
      return searchCards(q, data.boards, data.cards, data.comments).map((r) => r.card.title);
    };
    expect(find("écran", "Un écran")).toEqual(["Un écran"]);
    expect(find("ecran", "Un écran")).toEqual(["Un écran"]);
    expect(find("ecran", "Un dossier")).toEqual([]);
    expect(find("sol-4 dossier", "Un dossier")).toEqual(["Un dossier"]);
  });
});

describe("sameItems", () => {
  it("keeps the list before while it holds the very same items", () => {
    const a = {};
    const b = {};
    const before = [a, b];
    expect(sameItems(before, [a, b])).toBe(before);
    for (const now of [[b, a], [a], [a, {}]]) expect(sameItems(before, now)).toBe(now);
    expect(sameItems(undefined, before)).toBe(before);
  });
});

describe("textCache", () => {
  it("forgets the longest unused once full, never the one just kept", () => {
    const cache = textCache(10);
    cache.set("a", "aaaa");
    cache.set("b", "bbbb");
    expect(cache.get("a")).toBe("aaaa"); // read: now newer than b
    cache.set("c", "cccc");
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual(["aaaa", undefined, "cccc"]);
    cache.set("big", "x".repeat(50));
    expect(cache.get("big")).toHaveLength(50);
    expect(cache.get("a")).toBeUndefined();
  });
});
