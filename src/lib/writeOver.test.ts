import { describe, expect, it } from "vitest";
import type { HistoryEvent } from "../types";
import { appendOver, mergeFile, mergeList, mergeSettings, threeWay, unionEvents, writeOver } from "./writeOver";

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

describe("settings.json written from two computers (TOD-217)", () => {
  const at = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
  const cats = (...names: string[]) => names.map((n) => ({ id: n.toLowerCase(), name: n }));

  it("keeps the categories made on both", async () => {
    const start = { updatedAt: at(1), language: "fr", boardCategories: cats("Pause") };
    // The other computer added one meanwhile.
    const backend = disk({ ...start, boardCategories: cats("Pause", "Kanade"), updatedAt: at(2) });
    const ours = { ...start, boardCategories: cats("Pause", "Todoom"), updatedAt: at(3) };
    await writeOver(backend, "settings.json", JSON.stringify(ours), JSON.stringify(start), mergeSettings);
    expect(backend.read().boardCategories.map((c: { name: string }) => c.name)).toEqual(["Pause", "Kanade", "Todoom"]);
  });

  it("applies a rename, a removal and a new order made here, and keeps the templates of both", () => {
    const base = { updatedAt: at(1), boardCategories: cats("A", "B", "C"), cardTemplates: [{ name: "Bug" }] };
    const theirs = { ...base, boardCategories: [...cats("A", "B", "C"), { id: "d", name: "D" }], cardTemplates: [{ name: "Bug" }, { name: "Idée" }] };
    const ours = { ...base, boardCategories: [{ id: "c", name: "C" }, { id: "a", name: "A2" }], cardTemplates: [{ name: "Bug", description: "x" }] };
    const out = mergeSettings(base, ours, theirs);
    expect(out.boardCategories).toEqual([{ id: "c", name: "C" }, { id: "a", name: "A2" }, { id: "d", name: "D" }]);
    expect(out.cardTemplates).toEqual([{ name: "Bug", description: "x" }, { name: "Idée" }]);
  });

  it("drops what the other computer removed, unless we changed it", () => {
    expect(mergeList(cats("A", "B"), cats("A", "B"), cats("A"), "id")).toEqual(cats("A"));
    expect(mergeList(cats("A", "B"), [{ id: "a", name: "A" }, { id: "b", name: "B2" }], cats("A"), "id")).toEqual([{ id: "a", name: "A" }, { id: "b", name: "B2" }]);
  });

  it("keeps a setting changed elsewhere and writes ours", () => {
    const base = { updatedAt: at(1), language: "fr", theme: "dark" };
    expect(mergeSettings(base, { ...base, theme: "light" }, { ...base, language: "en" })).toMatchObject({ language: "en", theme: "light" });
  });
});

describe("lists of a board, a card and a project sheet (TOD-226)", () => {
  const label = (id: string, name: string) => ({ id, name, color: "blue" });
  const column = (id: string, name: string, collapsed = false) => ({ id, name, collapsed });
  const board = { id: "b", labels: [label("l1", "Bug"), label("l2", "UI")], columns: [column("todo", "À faire"), column("done", "Fait")], updatedAt: "1" };

  it("keeps a label added on disk and one renamed in the app", async () => {
    const backend = disk({ ...board, labels: [...board.labels, label("l3", "Agent")], updatedAt: "2" });
    const ours = { ...board, labels: [label("l1", "Anomalie"), label("l2", "UI")] };
    const decided: string[][] = [];
    expect(await writeOver(backend, "p", JSON.stringify(ours), JSON.stringify(board), undefined, (f) => decided.push(f))).toBe(true);
    expect(backend.read().labels.map((l: { name: string }) => l.name)).toEqual(["Anomalie", "UI", "Agent"]);
    expect(decided).toEqual([]);
  });

  it("keeps a column made on disk when one is folded in the app", () => {
    const theirs = { ...board, columns: [...board.columns, column("review", "A verifier")] };
    const ours = { ...board, columns: [column("todo", "À faire"), column("done", "Fait", true)] };
    expect(mergeFile(board, ours, theirs).columns).toEqual([column("todo", "À faire"), column("done", "Fait", true), column("review", "A verifier")]);
  });

  it("keeps a checklist line, a label and a link added on disk while the app ticks another line", () => {
    const card = { id: "c", labels: ["l1"], checklist: [{ id: "i1", text: "Écrire", done: false }], links: [{ type: "blocks", cardId: "x" }], updatedAt: "1" };
    const theirs = { ...card, labels: ["l1", "l3"], checklist: [...card.checklist, { id: "i2", text: "Tester", done: false }], links: [...card.links, { type: "relatesTo", cardId: "y" }] };
    const ours = { ...card, labels: [], checklist: [{ id: "i1", text: "Écrire", done: true }], links: [] };
    expect(mergeFile(card, ours, theirs)).toMatchObject({
      labels: ["l3"],
      checklist: [
        { id: "i1", done: true },
        { id: "i2", text: "Tester" },
      ],
      links: [{ type: "relatesTo", cardId: "y" }],
    });
  });

  it("writes the project sheet section by section", () => {
    const sheet = { boardId: "b", sections: { tech: { languages: ["TS"] } }, updatedAt: "1" };
    const theirs = { ...sheet, sections: { ...sheet.sections, ci: { provider: "GitHub Actions" } } };
    const ours = { ...sheet, sections: { tech: { languages: ["TS", "Rust"] } } };
    expect(mergeFile(sheet, ours, theirs).sections).toEqual({ tech: { languages: ["TS", "Rust"] }, ci: { provider: "GitHub Actions" } });
  });

  it("says which fields were changed both here and on disk: ours is kept", () => {
    const decided: string[] = [];
    const out = mergeFile({ ...board, name: "A" }, { ...board, name: "B", labels: [label("l1", "Ici"), label("l2", "UI")], updatedAt: "3" }, { ...board, name: "C", labels: [label("l1", "Là"), label("l2", "UI")], updatedAt: "2" }, decided);
    expect(out).toMatchObject({ name: "B", labels: [label("l1", "Ici"), label("l2", "UI")] });
    expect(decided).toEqual(["name", "labels[l1]"]);
  });
});

describe("this computer's history file of a card, not read yet (TOD-225)", () => {
  const event = (i: number): HistoryEvent => ({ at: `2026-12-${String(1 + Math.floor(i / 100)).padStart(2, "0")}T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`, by: { host: "PC" }, field: "column", from: "a", to: "b" });
  const file = (events: object[]) => JSON.stringify({ cardId: "c1", writer: "PC", events });
  /** A folder of one file, which may be missing; writes as the backends do with « expected ». */
  const folder = (content: string | null) => {
    const state = { content, writes: 0 };
    return {
      state,
      write: async (_path: string, next: string, expected?: string) => {
        if (state.content === null && expected) return "";
        if (state.content !== null && expected !== undefined && (JSON.parse(state.content).updatedAt ?? "") !== expected) return state.content;
        state.content = next;
        state.writes++;
        return null;
      },
    };
  };

  it("keeps its 300 events: a move adds the 301st", async () => {
    const old = Array.from({ length: 300 }, (_, i) => event(i));
    const disk = folder(file(old));
    const moved = { at: "2026-12-20T10:00:00.000Z", by: { host: "PC" }, field: "column", from: "todo", to: "doing" };
    // The app had nothing of it in memory: it writes only the new event.
    await appendOver(disk, "boards/b/history/c1/PC.json", file([moved]));
    const events = JSON.parse(disk.state.content!).events;
    expect(events).toHaveLength(301);
    expect(events.at(-1)).toEqual(moved);
    expect(disk.state.writes).toBe(1);
  });

  it("is written as it is when it doesn't exist yet, and never twice the same event", async () => {
    const disk = folder(null);
    await appendOver(disk, "p", file([event(1)]));
    expect(JSON.parse(disk.state.content!).events).toEqual([event(1)]);
    await appendOver(disk, "p", file([event(1), event(2)]));
    expect(JSON.parse(disk.state.content!).events).toEqual([event(1), event(2)]);
  });

  it("is never written over when its events aren't a list", async () => {
    const disk = folder(JSON.stringify({ cardId: "c1", writer: "PC", events: "abîmé" }));
    await expect(appendOver(disk, "p", file([event(1)]))).rejects.toThrow(/pas lisible/);
    expect(JSON.parse(disk.state.content!).events).toBe("abîmé");
  });

  it("puts the events in time order", () => {
    expect(unionEvents([event(3)], [event(1), event(3)]).map((e) => e.at)).toEqual([event(1).at, event(3).at]);
  });
});

describe("a file gone since the change was made (TOD-224)", () => {
  it("isn't written back: the change is dropped and the folder read again", async () => {
    let content: string | null = null;
    const backend = {
      write: async (_path: string, next: string, expected?: string) => {
        if (content === null && expected) return "";
        content = next;
        return null;
      },
    };
    let gone = 0;
    const card = { id: "c1", title: "Carte", updatedAt: "2026-12-01T00:00:00.000Z" };
    expect(await writeOver(backend, "boards/a/cards/c1.json", JSON.stringify({ ...card, title: "Annulé" }), JSON.stringify(card), undefined, undefined, () => gone++)).toBe(true);
    expect(content).toBeNull();
    expect(gone).toBe(1);
    // Without a base (a new card), it is written.
    expect(await writeOver(backend, "boards/a/cards/c2.json", JSON.stringify({ ...card, id: "c2" }))).toBe(false);
    expect(content).not.toBeNull();
  });
});
