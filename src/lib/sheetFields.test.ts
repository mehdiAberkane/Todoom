import { describe, expect, it } from "vitest";
import type { Board, Card, CardComment } from "../types";
import { emptyInfo, writeSection, type BoardInfo } from "./boardInfo";
import { boardMarkdown } from "./exporter";
import { setLang } from "./i18n";
import { draftOf, fieldsOf, isFilled, projectLife, sheetMarkdown } from "./sheetFields";
import { parse } from "./store";
import { boardInfoProblem } from "./validate";

setLang("fr");
const by = { host: "PC", agent: "Claude" };
const board = { id: "b1", name: "Todoom", columns: [{ id: "todo", name: "À faire" }, { id: "doing", name: "En cours" }], labels: [], updatedAt: "1" } as unknown as Board;

describe("the project sheet's page (TOD-129)", () => {
  it("turns a section into a draft and back, emptied fields removed", () => {
    const values = {
      state: "active",
      summary: "Tickets",
      links: [{ label: "Dépôt", url: "https://github.com/x/y" }],
      text: "Notes",
      filledAt: "1",
      filledBy: by,
    };
    const draft = draftOf("identity", values);
    expect(draft).toEqual({ text: "Notes", state: "active", summary: "Tickets", links: [{ label: "Dépôt", url: "https://github.com/x/y" }] });
    // Emptied in the page: the summary and the text go; a row without its first column too.
    const fields = fieldsOf("identity", { ...draft, summary: "  ", text: "", links: [{ label: " Site ", url: "" }, { label: "", url: "https://x" }] });
    expect(fields).toEqual({ text: null, state: "active", summary: null, links: [{ label: "Site" }] });
    const info = writeSection({ boardId: "b1", sections: { identity: values as never } }, "identity", fields, by, "2");
    expect(info.sections.identity).toEqual({ state: "active", links: [{ label: "Site" }], filledAt: "2", filledBy: by });
  });

  it("edits lists one per line, yes / no, the release as one object", () => {
    const tech = fieldsOf("tech", { ...draftOf("tech", undefined), languages: "Rust\n\n TypeScript ", platforms: "" });
    expect(tech).toMatchObject({ languages: ["Rust", "TypeScript"], platforms: null, frameworks: null });
    const ci = fieldsOf("ci", { ...draftOf("ci", { autoMerge: true }), protectedBranch: "no" });
    expect(ci).toMatchObject({ protectedBranch: false, autoMerge: true });
    expect(draftOf("ci", { autoMerge: false }).autoMerge).toBe("no");
    const releases = draftOf("releases", { latest: { version: "v0.21.0", date: "02/12" } });
    expect(releases.latest).toEqual([{ version: "v0.21.0", date: "02/12", url: "" }]);
    expect(fieldsOf("releases", releases).latest).toEqual({ version: "v0.21.0", date: "02/12" });
    expect(fieldsOf("releases", { ...releases, latest: [{ version: "" }] }).latest).toBeNull();
  });

  it("removes a check whose state is emptied, keeps the others written", () => {
    let info: BoardInfo = writeSection(emptyInfo("b1"), "security", { checks: { sast: { state: "yes", tool: "CodeQL" }, dast: { state: "no" } } }, by, "1");
    const draft = draftOf("security", info.sections.security as Record<string, unknown>);
    const checks = draft.checks as Record<string, { state: string; tool: string; where: string; note: string }>;
    checks.dast.state = "";
    checks.sca = { state: "unknown", tool: " ", where: "", note: "" };
    info = writeSection(info, "security", fieldsOf("security", draft), by, "2");
    expect(info.sections.security!.checks).toEqual({ sast: { state: "yes", tool: "CodeQL" }, sca: { state: "unknown" } });
    expect(boardInfoProblem(info)).toBeNull();
  });

  it("says when a section holds something", () => {
    expect(isFilled(undefined)).toBe(false);
    expect(isFilled({ filledAt: "1", filledBy: by })).toBe(false);
    expect(isFilled({ checks: {}, filledAt: "1" })).toBe(false);
    expect(isFilled({ items: ["dette"] })).toBe(true);
  });

  it("computes the project's life from the board's cards, never from the sheet", () => {
    const card = (id: string, extra: Partial<Card>) => ({ id, boardId: "b1", columnId: "todo", archivedAt: null, updatedAt: "2026-12-01T10:00:00Z", ...extra }) as Card;
    const cards = [card("a", {}), card("b", { columnId: "doing", claimedBy: { host: "PC", at: "1" } }), card("c", { archivedAt: "1", updatedAt: "2026-11-01" })];
    const comments = { a: [{ createdAt: "2026-12-02T09:00:00Z" } as CardComment] };
    const life = projectLife(board, cards, comments, [{ count: 2 }, { count: 4 }, { count: 0 }, { count: 3 }, { count: 1 }, { count: 5 }]);
    expect(life).toEqual({
      open: 2,
      columns: [{ name: "À faire", count: 1 }, { name: "En cours", count: 1 }],
      doneThisWeek: 5,
      perWeek: 2,
      claimed: 1,
      lastActivity: "2026-12-02T09:00:00Z",
    });
    expect(projectLife(board, [], {}, []).perWeek).toBeNull();
  });

  it("ends the detailed export with the sheet, related boards by name", () => {
    let info = writeSection(emptyInfo("b1"), "security", { checks: { sast: { state: "yes", tool: "CodeQL", where: ".github/workflows/codeql.yml" } } }, by, "1");
    info = writeSection(info, "related", { boards: [{ board: "b2", why: "même base" }] }, by, "1");
    info = writeSection(info, "ci", { autoMerge: true, text: "Fusion par squash." }, by, "1");
    const md = sheetMarkdown(info, (id) => (id === "b2" ? "Kanade" : id));
    expect(md).toContain("## 🗂 Fiche projet");
    expect(md).toContain("- ✓ SAST (analyse du code) : en place (CodeQL — `.github/workflows/codeql.yml`)");
    expect(md).toContain("  - Kanade — même base");
    expect(md).toContain("- Fusion automatique : oui");
    expect(md).toContain("Fusion par squash.");
    expect(sheetMarkdown(emptyInfo("b1"), String)).toBe("");
    expect(boardMarkdown(board, [], { details: true, info })).toContain("Fiche projet");
    expect(boardMarkdown(board, [], { info })).not.toContain("Fiche projet");
  });

  it("is read with the folder, a broken or misplaced one listed as ignored", () => {
    const boardFile = { path: "boards/b1/board.json", content: JSON.stringify(board) };
    const sheet = (content: unknown, path = "boards/b1/info.json") => ({ path, content: typeof content === "string" ? content : JSON.stringify(content) });
    const older = { boardId: "b1", updatedAt: "1", sections: { watch: { items: ["ancienne"] } } };
    const newer = { boardId: "b1", updatedAt: "2", sections: { watch: { items: ["récente"] } } };
    const data = parse([boardFile, sheet(older), sheet(newer, "boards/b1/info (1).json")]);
    expect(data.info.b1.sections.watch?.items).toEqual(["récente"]);
    const bad = parse([boardFile, sheet("{ abîmé"), sheet({ boardId: "b2", sections: {} }, "boards/b2x/info.json")]);
    expect(bad.info).toEqual({});
    expect(bad.issues.map((i) => [i.path, i.reason.code])).toEqual([
      ["boards/b1/info.json", "invalid_json"],
      ["boards/b2x/info.json", "bad_field"],
    ]);
  });
});
