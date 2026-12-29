import { beforeAll, describe, expect, it } from "vitest";
import { filterNames, hiddenByColumn, isFiltering } from "./filterSummary";
import { setLang } from "./i18n";
import { NO_FILTER } from "./sorting";

const labels = [{ id: "bug", name: "Bug", color: "#f00" }];
const priorities = [{ id: "p1", name: "P1", color: "#f00" }];

beforeAll(() => setLang("fr"));

describe("an active filter (TOD-301)", () => {
  it("is any of them, blanks aside", () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering({ ...NO_FILTER, query: "  " })).toBe(false);
    for (const f of [{ query: "x" }, { labels: ["bug"] }, { priorities: ["p1"] }, { due: "today" as const }, { parent: "card" }]) expect(isFiltering({ ...NO_FILTER, ...f })).toBe(true);
  });

  it("names everything it asks for", () => {
    const f = { query: " login ", labels: ["bug"], priorities: ["p1"], due: "today" as const, parent: "card" };
    expect(filterNames(f, labels, priorities, "TOD-3")).toEqual(["« login »", "P1", "Bug", "Aujourd'hui", "Groupe : TOD-3"]);
  });

  it("says so when it holds a label that was deleted, which no chip shows", () => {
    expect(filterNames({ ...NO_FILTER, labels: ["gone"] }, labels, priorities, "")).toEqual(["étiquette supprimée"]);
  });

  it("counts what each column leaves out", () => {
    expect(hiddenByColumn({ a: ["1", "2", "3"], b: ["4"], c: [] }, { a: ["2"], b: ["4"], c: [] })).toEqual({ a: 2, b: 0, c: 0 });
  });
});
