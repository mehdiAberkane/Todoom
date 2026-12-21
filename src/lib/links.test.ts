import { describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { blocksNoMore, checklistDone, createsPartCycle, inGroup, parentsIn, partProgress, columnRole, indexCards, inverseOf, isClosed, isFinished, isLinkType, knownLinks, openBlockers, roleByName, roleOfName, withLink, withoutLink } from "./links";
import { cardProblem } from "./validate";

const board = (id: string, columns: string[]): Board => ({
  id,
  name: id,
  columns: columns.map((name, i) => ({ id: `${id}-c${i}`, name })),
  labels: [],
  createdAt: "",
  updatedAt: "",
});

const card = (id: string, boardId: string, columnId: string, patch: Partial<Card> = {}): Card => ({
  id,
  boardId,
  columnId,
  order: 0,
  title: id,
  description: "",
  labels: [],
  priority: null,
  due: null,
  checklist: [],
  links: [],
  branch: null,
  mergeRequest: null,
  claimedBy: null,
  archivedAt: null,
  createdAt: "",
  updatedAt: "",
  ...patch,
});

describe("links", () => {
  it("reverses each kind", () => {
    expect(inverseOf("dependsOn")).toBe("blocks");
    expect(inverseOf("blocks")).toBe("dependsOn");
    expect(inverseOf("duplicateOf")).toBe("duplicatedBy");
    expect(inverseOf("relatesTo")).toBe("relatesTo");
    expect(inverseOf("whatever")).toBe("relatesTo");
  });

  it("keeps one link per pair of cards", () => {
    const a = withLink(withLink(card("a", "b1", "x"), "relatesTo", "b"), "dependsOn", "b");
    expect(a.links).toEqual([{ type: "dependsOn", cardId: "b" }]);
    expect(withoutLink(a, "b").links).toEqual([]);
  });

  it("counts a card finished when archived or in a « Terminé » column", () => {
    const b = board("b1", ["À faire", "Terminé", "Done"]);
    expect(isFinished(card("x", "b1", "b1-c0"), b)).toBe(false);
    expect(isFinished(card("x", "b1", "b1-c1"), b)).toBe(true);
    expect(isFinished(card("x", "b1", "b1-c2"), b)).toBe(true);
    expect(isFinished(card("x", "b1", "b1-c0", { archivedAt: "2026-01-01" }), b)).toBe(true);
  });

  it("is blocked only by unfinished cards it depends on, across boards", () => {
    const solaris = board("sol", ["À faire", "Terminé"]);
    const nyx = board("nyx", ["À faire", "Terminé"]);
    const a = card("a", "sol", "sol-c0", {
      links: [
        { type: "dependsOn", cardId: "n1" },
        { type: "dependsOn", cardId: "n2" },
        { type: "relatesTo", cardId: "n3" },
        { type: "dependsOn", cardId: "gone" },
      ],
    });
    const index = indexCards([solaris, nyx], {
      sol: [a],
      nyx: [card("n1", "nyx", "nyx-c0"), card("n2", "nyx", "nyx-c1"), card("n3", "nyx", "nyx-c0")],
    });
    expect(openBlockers(a, index).map((l) => l.card.id)).toEqual(["n1"]);
  });

  it("counts a checklist item turned into a card as done once that card is finished", () => {
    const b = board("b", ["À faire", "Terminé"]);
    const index = indexCards([b], { b: [card("open", "b", "b-c0"), card("closed", "b", "b-c1")] });
    const parent = card("p", "b", "b-c0", {
      checklist: [
        { id: "1", text: "x", done: true },
        { id: "2", text: "y", done: false, cardId: "closed" },
        { id: "3", text: "z", done: true, cardId: "open" },
        { id: "4", text: "w", done: false, cardId: "gone" },
      ],
    });
    expect(checklistDone(parent, index)).toBe(2);
    expect(cardProblem({ id: "x", checklist: [{ id: "1", text: "t", done: false, cardId: 3 }] })).toEqual({ code: "bad_field", field: "checklist" });
  });

  it("is checked when files are read", () => {
    expect(cardProblem({ id: "x", links: [{ type: "dependsOn", cardId: "y" }] })).toBeNull();
    expect(cardProblem({ id: "x", links: [{ type: "dependsOn" }] })).toEqual({ code: "bad_field", field: "links" });
  });
});

describe("a dependency done from « A verifier » (TOD-102)", () => {
  const plainBoard = board("p", ["À faire", "En cours", "A verifier", "Terminé"]);
  const quick: Board = { ...board("q", ["À faire", "En cours", "A verifier", "Terminé"]), dependencyDoneAt: "review" };

  it("only on a board set so, and only for blocking: really done stays « Terminé »", () => {
    const inReview = (b: Board) => card("x", b.id, `${b.id}-c2`);
    expect(blocksNoMore(inReview(plainBoard), plainBoard)).toBe(false);
    expect(blocksNoMore(inReview(quick), quick)).toBe(true);
    expect(isFinished(inReview(quick), quick)).toBe(false);
    // In progress or to do still blocks; finished or archived never does.
    expect(blocksNoMore(card("x", "q", "q-c1"), quick)).toBe(false);
    expect(blocksNoMore(card("x", "p", "p-c3"), plainBoard)).toBe(true);
    expect(blocksNoMore(card("x", "p", "p-c0", { archivedAt: "2026-11-29T10:00:00.000Z" }), plainBoard)).toBe(true);
  });

  it("follows the board of the card that blocks, not the one waiting", () => {
    const onQuick = card("onQuick", "q", "q-c2");
    const onPlain = card("onPlain", "p", "p-c2");
    const waiting = card("waiting", "p", "p-c0", { links: [{ type: "dependsOn", cardId: "onQuick" }, { type: "dependsOn", cardId: "onPlain" }] });
    const index = indexCards([plainBoard, quick], { p: [onPlain, waiting], q: [onQuick] });
    expect(openBlockers(waiting, index).map((l) => l.card.id)).toEqual(["onPlain"]);
  });
});

describe("the role of a column (TOD-205)", () => {
  it("is read from its name, case and accents ignored", () => {
    const names = ["À faire", "Backlog", "EN COURS", "A vérifier", "Terminé", "Done", "Give Up", "Abandonné", "Won't do", "Parking", "Echec"];
    expect(names.map(roleOfName)).toEqual(["todo", "todo", "doing", "review", "done", "done", "abandoned", "abandoned", "abandoned", "todo", "todo"]);
  });

  it("is the one chosen, a role this version doesn't know being ignored", () => {
    expect(columnRole({ name: "Parking", role: "abandoned" })).toBe("abandoned");
    expect(columnRole({ name: "Terminé", role: "todo" })).toBe("todo");
    expect(columnRole({ name: "Terminé", role: "magic" })).toBe("done");
    // History keeps names: the board's column of that name gives its role.
    const b: Board = { ...board("r", ["Parking"]), columns: [{ id: "r-c0", name: "Parking", role: "done" }] };
    expect(roleByName(b, "parking")).toBe("done");
    expect(roleByName(b, "Give up")).toBe("abandoned");
  });

  it("closes a card given up without counting it as finished, and it blocks nothing any more", () => {
    const b = board("g", ["À faire", "Terminé", "Give Up"]);
    const givenUp = card("gone", "g", "g-c2");
    expect(isFinished(givenUp, b)).toBe(false);
    expect(isClosed(givenUp, b)).toBe(true);
    expect(blocksNoMore(givenUp, b)).toBe(true);
    const waiting = card("waiting", "g", "g-c0", { links: [{ type: "dependsOn", cardId: "gone" }] });
    expect(openBlockers(waiting, indexCards([b], { g: [givenUp, waiting] }))).toEqual([]);
    // A column chosen as done counts as finished, whatever its name.
    const chosen: Board = { ...b, columns: b.columns.map((c) => (c.id === "g-c0" ? { ...c, role: "done" } : c)) };
    expect(isFinished(card("x", "g", "g-c0"), chosen)).toBe(true);
  });
});

describe("a link of a type this version doesn't know (TOD-94)", () => {
  it("isn't counted nor shown, but stays when the card gets another link", () => {
    const card = { id: "a", links: [{ type: "supersedes", cardId: "x" }] } as unknown as Card;
    expect(isLinkType("supersedes")).toBe(false);
    expect(isLinkType("constructor")).toBe(false);
    expect(knownLinks(card)).toEqual([]);
    const linked = withLink(card, "dependsOn", "b");
    expect(linked.links).toEqual([{ type: "supersedes", cardId: "x" }, { type: "dependsOn", cardId: "b" }]);
    expect(knownLinks(linked)).toEqual([{ type: "dependsOn", cardId: "b" }]);
  });
});

describe("a card grouping others (TOD-266)", () => {
  const b = board("b", ["À faire", "Terminé", "Abandonné"]);
  const [todo, done, given] = b.columns.map((c) => c.id);
  const epic = card("epic", "b", todo, { links: [{ type: "hasPart", cardId: "x" }, { type: "hasPart", cardId: "y" }, { type: "hasPart", cardId: "z" }, { type: "hasPart", cardId: "gone" }] });
  const x = card("x", "b", done, { links: [{ type: "partOf", cardId: "epic" }] });
  const y = card("y", "b", todo, { links: [{ type: "partOf", cardId: "epic" }] });
  const z = card("z", "b", given, { links: [{ type: "partOf", cardId: "epic" }] });
  const index = indexCards([b], { b: [epic, x, y, z] });

  it("reverses part of / contains, and keeps both in the card's format", () => {
    expect(inverseOf("partOf")).toBe("hasPart");
    expect(inverseOf("hasPart")).toBe("partOf");
    expect(isLinkType("partOf") && isLinkType("hasPart")).toBe(true);
    expect(cardProblem(x)).toBeNull();
  });

  it("counts its finished cards out of all but those given up, and those found only", () => {
    expect(partProgress(epic, index)).toEqual({ done: 1, total: 2 });
    expect(partProgress(y, index)).toBeNull();
  });

  it("never blocks: a part isn't waited for", () => {
    expect(openBlockers(y, index)).toEqual([]);
    expect(openBlockers(epic, index)).toEqual([]);
  });

  it("refuses a link that would make a card part of itself, at any depth", () => {
    const parents = parentsIn(index);
    expect(createsPartCycle("epic", "partOf", "y", parents)).toBe(true);
    expect(createsPartCycle("y", "hasPart", "epic", parents)).toBe(true);
    expect(createsPartCycle("epic", "partOf", "epic", parents)).toBe(true);
    expect(createsPartCycle("y", "partOf", "x", parents)).toBe(false);
    expect(createsPartCycle("epic", "dependsOn", "y", parents)).toBe(false);
  });

  it("filters the board on the group: the parent and its cards", () => {
    expect([epic, x, y, z, card("other", "b", todo)].filter((c) => inGroup(c, "epic")).map((c) => c.id)).toEqual(["epic", "x", "y", "z"]);
  });
});

