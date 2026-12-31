import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { searchCards } from "./search";
import { ANY, bothFilters, namesOn, narrows, readQuery, searchKeeps, viewOfSearch } from "./searchFilter";
import { viewRows } from "./views";

const board = (id: string, name: string, key: string, extra: Partial<Board> = {}): Board =>
  ({
    id,
    name,
    key,
    columns: [{ id: "todo", name: "À faire" }, { id: "done", name: "Terminé" }, { id: "off", name: "Abandonné" }],
    labels: [{ id: `${id}-sec`, name: "Sécurité", color: "#fff" }, { id: `${id}-debt`, name: "Dette technique", color: "#fff" }],
    archivedAt: null,
    createdAt: "",
    updatedAt: "",
    ...extra,
  }) as Board;
const card = (boardId: string, id: string, extra: Partial<Card> = {}): Card =>
  ({ id, boardId, columnId: "todo", number: 1, title: "Export", description: "", labels: [], priority: null, due: null, checklist: [], links: [], claimedBy: null, archivedAt: null, updatedAt: "2026-12-01", ...extra }) as unknown as Card;

const boards = [board("t", "Todoom", "TOD", { category: "k1" }), board("m", "Mokuro", "MOK", { formerKeys: ["OLD"] }), board("x", "Jeté", "BIN", { archivedAt: "2026-12-01" })];
const categories = [{ id: "k1", name: "En cours" }];
const read = (query: string) => {
  const { words, ...f } = readQuery(query, boards, categories);
  return [words, Object.fromEntries(Object.entries(f).filter(([, v]) => (Array.isArray(v) ? v.length : v)))];
};

describe("the search's criteria (TOD-334)", () => {
  it("are read in what is typed", () => {
    expect(read("tableau:TOD #Sécurité p1 fuite mémoire")).toEqual(["fuite mémoire", { boardId: "t", labels: ["Sécurité"], priorities: ["P1"] }]);
    expect(read("board:old #secu P2")).toEqual(["", { boardId: "m", labels: ["Sécurité"], priorities: ["P2"] }]);
    expect(read('#"dette technique" catégorie:"en cours" priorité:p3')).toEqual(["", { category: "k1", labels: ["Dette technique"], priorities: ["P3"] }]);
  });

  it("leave as words what names nothing known", () => {
    for (const q of ["#12", "tableau:nope", "tableau:", "p9", "tableau:Jeté", "https://x.fr/a:b", "TOD-12", '"', "#", "fix: export"]) expect(read(q)[1], q).toEqual({});
    expect(read("#12  export")[0]).toBe("#12 export");
    expect(read("TOD-12")[0]).toBe("TOD-12");
  });

  it("add up with what is chosen", () => {
    const chosen = { ...ANY, open: true, boardId: "t", labels: ["Sécurité"] };
    expect(bothFilters(readQuery("p1", boards), chosen)).toEqual({ open: true, boardId: "t", category: null, labels: ["Sécurité"], priorities: ["P1"] });
    expect(bothFilters(readQuery("tableau:mok", boards), chosen).boardId).toBe("m");
    expect([narrows(ANY), narrows(chosen)]).toEqual([false, true]);
    expect(namesOn(boards)).toEqual({ labels: ["Dette technique", "Sécurité"], priorities: ["P1", "P2", "P3"] });
  });

  const cards = {
    t: [card("t", "open", { labels: ["t-sec"], priority: "p1" }), card("t", "done", { columnId: "done" }), card("t", "off", { columnId: "off" }), card("t", "old", { archivedAt: "2026-12-01" })],
    m: [card("m", "other", { labels: ["m-sec"] })],
    x: [card("x", "trashed")],
  };
  const found = (query: string, chosen = ANY) => {
    const typed = readQuery(query, boards, categories);
    const f = bothFilters(typed, chosen);
    return searchCards(typed.words, boards, cards, {}, 50, narrows(f) ? searchKeeps(f) : undefined).map((r) => r.card.id).sort();
  };

  it("« open only » gives no finished, abandoned nor archived card", () => {
    expect(found("export")).toEqual(["done", "off", "old", "open", "other", "trashed"]);
    expect(found("export", { ...ANY, open: true })).toEqual(["open", "other"]);
    expect(found("export tableau:tod", { ...ANY, open: true })).toEqual(["open"]);
    expect(found("catégorie:en")).toEqual(["done", "off", "old", "open"]);
    expect(found("#sécurité")).toEqual(["open", "other"]);
    expect(found("#sécurité p1")).toEqual(["open"]);
  });

  it("make a view with the same cards", () => {
    const view = (query: string, chosen = ANY) => {
      const typed = readQuery(query, boards, categories);
      return viewRows(viewOfSearch("v", "V", typed.words, bothFilters(typed, chosen)), boards, cards).map((r) => r.card.id).sort();
    };
    expect(view("export", { ...ANY, open: true })).toEqual(["open", "other"]);
    expect(view("export catégorie:en")).toEqual(["done", "off", "open"]);
    expect(view("#sécurité tableau:mok")).toEqual(["other"]);
  });
});
