import { beforeAll, describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { setLang } from "./i18n";
import { applyTemplate, boardSetup, checkTemplates, defaultTemplate, fromSetup, MAX_TEMPLATES, putTemplate, templateOf } from "./templates";
import { settingsProblem } from "./validate";

// The templates follow the app's language, which defaults to the system's:
// pin it so the test reads the same on a French PC and an English CI runner.
beforeAll(() => setLang("fr"));

const source: Board = {
  id: "src",
  name: "Solaris",
  key: "SOL",
  columns: [
    { id: "c1", name: "À faire" },
    { id: "c2", name: "Terminé", collapsed: true, limit: 9 },
  ],
  labels: [{ id: "l1", name: "Fonctionnalité", color: "#00f" }],
  priorities: [{ id: "p", name: "Haute", color: "#f00" }],
  description: "## Dépôt\nC:/projets/solaris",
  createdAt: "",
  updatedAt: "",
};

describe("board templates", () => {
  it("sets up a development board: five columns, Done and Backlog collapsed, labels and a context", () => {
    const dev = boardSetup("dev", []);
    // Only Done archives its cards, after a month (TOD-246); the simple set-up too.
    expect(dev.columns.map((c) => c.archiveAfter ?? null)).toEqual([null, null, null, 30, null]);
    expect(boardSetup("simple", []).columns.map((c) => c.archiveAfter ?? null)).toEqual([null, null, 30]);
    expect(dev.columns.map((c) => [c.name, !!c.collapsed])).toEqual([
      ["À faire", false],
      ["En cours", false],
      ["A verifier", false],
      ["Terminé", true],
      ["Backlog", true],
    ]);
    expect(dev.labels.map((l) => l.name)).toContain("Bug");
    // Audit, the same pink as on every existing board (TOD-120).
    expect(dev.labels.find((l) => l.name === "Audit")?.color).toBe("#ff5fa2");
    expect(boardSetup("simple", []).labels.find((l) => l.name === "Audit")?.color).toBe("#ff5fa2");
    expect(dev.description).toContain("## Colonnes\n- « À faire » : prêt à être pris.\n- « En cours » : quelqu'un, ou un agent, travaille dessus (voir « Pris par »).\n- « A verifier » : fait, à relire et tester ; le compte rendu est en commentaire.\n- « Terminé » : vérifié.\n- « Backlog » : idées pas encore prévues.\n\n## Git");
  });

  it("copies a board's set-up, with new ids, and nothing else", () => {
    const made = fromSetup(boardSetup("copy:src", [source]));
    expect(made.columns.map((c) => [c.name, c.collapsed, c.limit])).toEqual([
      ["À faire", undefined, undefined],
      ["Terminé", true, 9],
    ]);
    expect(made.columns.every((c) => c.id && !["c1", "c2"].includes(c.id))).toBe(true);
    expect(made.labels[0]).toMatchObject({ name: "Fonctionnalité", color: "#00f" });
    expect(made.labels[0].id).not.toBe("l1");
    expect(made.priorities?.map((p) => p.name)).toEqual(["Haute"]);
    // Not its context (TOD-341): a text to fill in, with the copied board's columns.
    expect(made.description).not.toContain("solaris");
    expect(made.description).toContain("## Colonnes\n- « À faire » : prêt à être pris.\n- « Terminé » : vérifié.\n\n## Git");
    expect(fromSetup(boardSetup("copy:src", [{ ...source, description: undefined }])).description).toBe(made.description);
    expect("key" in made).toBe(false);
  });

  it("says what each column of the copied board is for, by its role or its name", () => {
    const columns = [{ id: "a", name: "Prêt", role: "todo" }, { id: "b", name: "Relecture", role: "review" }, { id: "c", name: "Backlog" }, { id: "d", name: "Abandonné" }, { id: "e", name: "Parking" }];
    const text = boardSetup("copy:src", [{ ...source, columns }]).description!;
    expect(text.split("\n").filter((l) => l.startsWith("- «")).map((l) => l.slice(2))).toEqual([
      "« Prêt » : prêt à être pris.",
      "« Relecture » : fait, à relire et tester ; le compte rendu est en commentaire.",
      "« Backlog » : idées pas encore prévues.",
      "« Abandonné » : ne sera pas fait ; la raison est en commentaire.",
      "« Parking » : …",
    ]);
  });

  it("starts new boards from the development set-up unless the settings choose another", () => {
    expect(defaultTemplate(undefined, [source])).toBe("dev");
    expect(defaultTemplate("simple", [source])).toBe("simple");
    expect(defaultTemplate("copy:src", [source])).toBe("copy:src");
    // The copied board was deleted, or the setting is unknown: back to the development set-up.
    expect(defaultTemplate("copy:gone", [source])).toBe("dev");
    expect(defaultTemplate("kanban", [source])).toBe("dev");
  });

  it("sets up a simple board: three columns, only Done collapsed, in the app's language", () => {
    const folded = () => boardSetup("simple", []).columns.map((c) => [c.name, !!c.collapsed]);
    expect(folded()).toEqual([
      ["À faire", false],
      ["En cours", false],
      ["Terminé", true],
    ]);
    setLang("en");
    try {
      expect(folded()).toEqual([
        ["To do", false],
        ["In progress", false],
        ["Done", true],
      ]);
    } finally {
      setLang("fr");
    }
    // The flag goes through to the new board.
    expect(fromSetup(boardSetup("simple", [])).columns.map((c) => !!c.collapsed)).toEqual([false, false, true]);
  });

  it("falls back to the simple set-up", () => {
    expect(boardSetup("copy:gone", []).columns.map((c) => c.name)).toEqual(["À faire", "En cours", "Terminé"]);
  });
});

describe("card templates", () => {
  it("fills the outline and adds the matching label once", () => {
    const card = { title: "Export", description: "", labels: [] as string[] } as Card;
    const feature = applyTemplate(card, "feature", source);
    expect(feature.description).toContain("## Besoin");
    expect(feature.labels).toEqual(["l1"]);
    expect(applyTemplate(feature, "feature", source).labels).toEqual(["l1"]);
    expect(applyTemplate(card, "bug", source).labels).toEqual([]);
    expect(applyTemplate(card, "bug", source).title).toBe("Export");
  });
});

describe("the user's card templates (TOD-192)", () => {
  const review = { name: "Revue", description: "## À lire", checklist: ["Tests", "Sécurité"], labels: ["FONCTIONNALITE", "Absente"], priority: "haute" };
  const blank = { title: "Export", description: "Mon texte", labels: [], checklist: [], priority: null } as unknown as Card;

  it("fills a card, leaving out a label or priority the board doesn't have", () => {
    const card = applyTemplate(blank, review, source);
    expect(card).toMatchObject({ title: "Export", description: "## À lire", labels: ["l1"], priority: "p" });
    expect(card.checklist.map((i) => [i.text, i.done])).toEqual([["Tests", false], ["Sécurité", false]]);
    expect(applyTemplate(blank, { ...review, priority: "Urgent" }, source).priority).toBeNull();
    // Clicked twice: nothing twice. Without a description, the card keeps its own.
    expect(applyTemplate(card, review, source).checklist).toHaveLength(2);
    expect(applyTemplate(blank, { ...review, description: "" }, source).description).toBe("Mon texte");
  });

  it("is made of a card, by names, and gives that card back", () => {
    const card = applyTemplate(blank, review, source);
    const made = templateOf({ ...card, checklist: card.checklist.map((i) => ({ ...i, done: true })) }, source, "Copie");
    expect(made).toEqual({ name: "Copie", description: "## À lire", checklist: ["Tests", "Sécurité"], labels: ["Fonctionnalité"], priority: "Haute" });
    expect(applyTemplate(blank, made, source).checklist.every((i) => !i.done)).toBe(true);
  });

  it("replaces the one of the same name, or the one renamed, and adds the others", () => {
    const list = putTemplate([], { ...review, checklist: [" Tests ", "", "Tests"] });
    expect(list[0].checklist).toEqual(["Tests"]);
    expect(putTemplate(list, { ...review, name: "revue", description: "x" }).map((x) => x.description)).toEqual(["x"]);
    expect(putTemplate(list, { ...review, name: "Relecture" }, "Revue").map((x) => x.name)).toEqual(["Relecture"]);
    expect(putTemplate(list, { ...review, name: "Autre" })).toHaveLength(2);
  });

  it("says why a list can't be kept", () => {
    const many = (n: number, description = "") => Array.from({ length: n }, (_, i) => ({ ...review, name: `M${i}`, description }));
    expect(checkTemplates(many(MAX_TEMPLATES))).toBeNull();
    expect(checkTemplates(many(MAX_TEMPLATES + 1))).toBe("full");
    expect(checkTemplates(many(11, "x".repeat(100_000)))).toBe("big");
    expect(checkTemplates([{ ...review, name: "" }])).toBe("name");
    expect(checkTemplates([{ ...review, checklist: ["x".repeat(2_001)] }])).toBe("long");
  });

  it("is checked when the settings are read", () => {
    const why = (cardTemplates: unknown) => settingsProblem({ cardTemplates });
    expect(why([review])).toBeNull();
    for (const bad of [{}, [null], [{ ...review, name: "" }], [{ ...review, description: 3 }], [{ ...review, checklist: [1] }], [{ ...review, checklist: undefined }], [{ ...review, labels: "Bug" }], [{ ...review, priority: 1 }]])
      expect(why(bad)).toEqual({ code: "bad_field", field: "cardTemplates" });
  });
});
