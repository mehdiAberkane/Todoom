import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "../types";
import { addToJournal, afterUndo, cardCopies, cardOfPath, clearJournal, decidedEntry, loadJournal, MAX_JOURNAL, recordDecided, takeBack, undoneIn, unseen, type JournalEntry } from "./conflictJournal";
import { mergeFile, writeOver } from "./writeOver";
import type { UndoGroup } from "./undo";

const card = (patch: Partial<Card> = {}): Card => ({
  id: "c1", number: 1, boardId: "b1", columnId: "todo", order: 0, title: "Carte", description: "", labels: [], priority: null, due: null,
  checklist: [{ id: "i1", text: "un", done: false }, { id: "i2", text: "deux", done: false }], links: [], branch: null, mergeRequest: null,
  claimedBy: null, archivedAt: null, createdAt: "", updatedAt: "2026-01-01T00:00:00.000Z", ...patch,
});

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
});

describe("the conflict journal (TOD-268)", () => {
  it("after two writes crossing on a card, shows the field settled and takes the other value back", async () => {
    const base = card();
    let content = JSON.stringify({ ...base, title: "Titre de l'agent", checklist: [{ id: "i1", text: "un (agent)", done: false }, base.checklist[1]], updatedAt: "2026-01-02T00:00:00.000Z" });
    const backend = {
      write: async (_p: string, next: string, expected?: string) => {
        if (expected !== undefined && JSON.parse(content).updatedAt !== expected) return content;
        content = next;
        return null;
      },
    };
    const ours = { ...base, title: "Mon titre", checklist: [{ id: "i1", text: "un (moi)", done: false }, base.checklist[1]] };
    let journal: JournalEntry[] = [];
    await writeOver(backend, "boards/b1/cards/c1.json", JSON.stringify(ours), JSON.stringify(base), mergeFile, (fields, o, t) => {
      journal = addToJournal(journal, decidedEntry("boards/b1/cards/c1.json", "Mon titre", fields, o, t));
    });
    expect(journal).toHaveLength(1);
    const [title, item] = journal[0].fields;
    expect(title).toMatchObject({ field: "title", mine: "Mon titre", other: "Titre de l'agent" });
    expect(item).toMatchObject({ field: "checklist", item: "i1", mine: { text: "un (moi)" }, other: { text: "un (agent)" } });
    expect(loadJournal()).toEqual(journal);

    const now = JSON.parse(content) as Card;
    expect(now.title).toBe("Mon titre");
    expect(takeBack(now, title)?.title).toBe("Titre de l'agent");
    expect(takeBack(now, item)?.checklist.map((i) => i.text)).toEqual(["un (agent)", "deux"]);
    expect(takeBack(now, { field: "updatedAt", mine: 1, other: 2 })).toBeNull();
    expect(takeBack(undefined, title)).toBeNull();
    expect(takeBack(now, { field: "checklist", item: "i2", mine: now.checklist[1], other: undefined })?.checklist).toHaveLength(1);
  });

  it("keeps an undo left alone, caps and clears the journal, counts what is new", () => {
    const group = { entries: [{ kind: "card", id: "c1", before: card(), after: card({ title: "Après" }) }] } as unknown as UndoGroup;
    expect(afterUndo([], group, 0)).toEqual([]);
    const journal = afterUndo([], group, 2, new Date("2026-12-21T10:00:00Z"));
    expect(journal[0]).toMatchObject({ kind: "undo", name: "Après", n: 2 });
    expect(unseen(journal, [{ at: "2026-12-21T11:00:00.000Z" }], "2026-12-21T09:00:00.000Z")).toBe(2);
    expect(unseen(journal, [], "2026-12-21T10:30:00.000Z")).toBe(0);
    let long: JournalEntry[] = [];
    for (let i = 0; i < MAX_JOURNAL + 5; i++) long = addToJournal(long, journal[0]);
    expect(long).toHaveLength(MAX_JOURNAL);
    expect(clearJournal()).toEqual([]);
    expect(loadJournal()).toEqual([]);
    localStorage.setItem("todoom-conflict-journal", "{oops");
    expect(loadJournal()).toEqual([]);
  });

  it("names a card by its path, and lists the Drive copies that differ from the card now", () => {
    expect(cardOfPath("boards/b1/cards/c1.json")).toEqual({ boardId: "b1", cardId: "c1" });
    expect(cardOfPath("boards/b1/board.json")).toBeNull();
    expect(cardOfPath("boards/../cards/c1.json")).toBeNull();
    const now = card();
    const files = [
      { path: "boards/b1/conflicts/c1 (1) 1766300000000.json", content: JSON.stringify({ ...now, title: "Version Drive" }) },
      { path: "boards/b1/conflicts/c1 1766200000000.json", content: JSON.stringify(now) },
      { path: "boards/b1/conflicts/gone 1766300000000.json", content: "{}" },
      { path: "boards/b1/conflicts/board (1) 1766300000000.json", content: "{}" },
      { path: "boards/b1/conflicts/c1 1766400000000.json", content: "not json" },
    ];
    const copies = cardCopies(files, (b, c) => (b === "b1" && c === "c1" ? now : undefined));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ cardId: "c1", title: "Carte", fields: [{ field: "title", mine: "Carte", other: "Version Drive" }] });
  });

  it("gives the store its updates as functions of the journal", () => {
    const decided = recordDecided("boards/b/cards/c.json", "TOD-1", ["title"], { title: "a" }, { title: "b" })([]);
    expect(decided).toHaveLength(1);
    expect(undoneIn({ label: "x", entries: [] } as unknown as UndoGroup, 0)(decided)).toEqual(afterUndo(decided, { label: "x", entries: [] } as unknown as UndoGroup, 0));
  });
});
