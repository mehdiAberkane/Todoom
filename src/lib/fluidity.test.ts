// What lets a large board stay fluid (TOD-158): unchanged things stay the same objects.
import { describe, expect, it } from "vitest";
import { textCache } from "./lru";
import { sameItems } from "./same";
import { searchCards } from "./search";
import { forgetMissing, keptFiles } from "./loadFolder";
import { afterLoad, parse } from "./store";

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

describe("a reload after one change (TOD-247)", () => {
  const other = { path: "boards/o/board.json", content: board.content.replace('"id":"b"', '"id":"o"').replace("SOL", "OTH") };
  const on = (id: string, title: string) => ({ path: `boards/o/cards/${id}.json`, content: card(id, title).content.replace('"boardId":"b"', '"boardId":"o"') });
  const said = (cardId: string, id: string, text: string) => ({ path: `boards/b/comments/${cardId}/${id}.json`, content: JSON.stringify({ id, cardId, createdAt: at, author: { host: "PC" }, text }) });
  const past = (cardId: string, writer: string, n: number) => ({
    path: `boards/b/history/${cardId}/${writer}.json`,
    content: JSON.stringify({ cardId, writer, events: Array.from({ length: n }, () => ({ at, field: "created", by: { host: "PC" } })) }),
  });
  const settings = { path: "settings.json", content: JSON.stringify({ updatedAt: at }) };
  const base = [board, other, card("k1", "Un"), card("k2", "Deux"), on("k7", "Ailleurs"), said("k1", "c1", "un"), said("k2", "c2", "deux"), past("k1", "PC", 1), past("k2", "PC", 1), settings];
  const load = (prev: ReturnType<typeof parse>, files: typeof base) => afterLoad(prev, { files, pending: [], revision: "r", unchanged: false } as never, new Map());
  const changed = (path: string, file: (typeof base)[number]) => base.map((f) => (f.path === path ? file : f));

  it("keeps the lists of the other boards, and every group that didn't move", () => {
    const first = load(parse([]), base);
    expect(first.issues).toEqual([]);
    const next = load(first, changed("boards/b/cards/k1.json", card("k1", "Changée")));
    expect(next.cards).not.toBe(first.cards);
    expect(next.cards.b.map((c) => c.title)).toEqual(["Changée", "Deux"]);
    expect(next.cards.o).toBe(first.cards.o);
    for (const kept of ["boards", "comments", "history", "attachments", "info", "settings"] as const) expect(next[kept], kept).toBe(first[kept]);
  });

  it("gives new groups only to the card whose comments or history moved", () => {
    const first = load(parse([]), base);
    const talked = load(first, [...base, said("k1", "c3", "encore")]);
    expect(talked.comments.k1.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(talked.comments.k2).toBe(first.comments.k2);
    expect(talked.cards).toBe(first.cards);
    const went = load(talked, changed("boards/b/history/k1/PC.json", past("k1", "PC", 2)));
    expect(went.history.k1.PC).toHaveLength(2);
    expect(went.history.k2).toBe(first.history.k2);
    // The comment taken away again is gone.
    expect(went.comments.k1.map((c) => c.id)).toEqual(["c1"]);
  });

  it("forgets the files that are gone", () => {
    load(parse([]), base);
    const kept = keptFiles();
    load(parse([]), base.slice(0, 3));
    expect([kept, keptFiles()]).toEqual([base.length, 3]);
    forgetMissing([]);
    expect(keptFiles()).toBe(0);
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
