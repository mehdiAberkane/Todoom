import { describe, expect, it } from "vitest";
import { emptyInfo, infoPath, INFO_SECTIONS, isInfoSection, writeSection } from "./boardInfo";
import { boardInfoProblem } from "./validate";

const by = { host: "PC", agent: "Claude" };
const at = "2026-12-02T12:00:00.000Z";

describe("the project sheet (TOD-127)", () => {
  it("lives apart from board.json, and is empty without a file", () => {
    expect(infoPath("b1")).toBe("boards/b1/info.json");
    expect(emptyInfo("b1")).toEqual({ boardId: "b1", sections: {} });
    expect(boardInfoProblem(emptyInfo("b1"))).toBeNull();
    expect(INFO_SECTIONS[0]).toBe("identity");
    expect(isInfoSection("security")).toBe(true);
    expect(isInfoSection("__proto__")).toBe(false);
  });

  it("writes a section signed and dated, keeping the fields not given, null removing one", () => {
    let info = writeSection(emptyInfo("b1"), "tech", { languages: ["Rust"], platforms: ["Windows"], filledBy: { host: "faux" } }, by, at);
    expect(info.sections.tech).toEqual({ languages: ["Rust"], platforms: ["Windows"], filledAt: at, filledBy: by });
    info = writeSection(info, "tech", { languages: ["Rust", "TypeScript"], platforms: null }, { host: "Mac" }, "2026-12-03");
    expect(info.sections.tech).toEqual({ languages: ["Rust", "TypeScript"], filledAt: "2026-12-03", filledBy: { host: "Mac" } });
    // replace: a new analysis of the section, from empty.
    info = writeSection(info, "tech", { text: "Tauri" }, by, at, true);
    expect(info.sections.tech).toEqual({ text: "Tauri", filledAt: at, filledBy: by });
  });

  it("merges the security and quality checks one by one", () => {
    let info = writeSection(emptyInfo("b1"), "security", { checks: { sast: { state: "yes", tool: "CodeQL", where: ".github/workflows/codeql.yml" }, dast: { state: "no" } } }, by, at);
    info = writeSection(info, "security", { checks: { sca: { state: "yes", tool: "Dependabot" }, dast: null } }, by, at);
    expect(Object.keys(info.sections.security!.checks!)).toEqual(["sast", "sca"]);
    expect(boardInfoProblem(info)).toBeNull();
  });

  it("refuses a sheet of the wrong shape, naming the section", () => {
    const sheet = (sections: unknown) => ({ boardId: "b1", sections });
    expect(boardInfoProblem(sheet({ security: { checks: { sast: { state: "peut-être" } } } }))).toEqual({ code: "bad_field", field: "sections.security" });
    expect(boardInfoProblem(sheet({ security: { checks: { antivirus: { state: "yes" } } } }))).toEqual({ code: "bad_field", field: "sections.security" });
    expect(boardInfoProblem(sheet({ identity: { state: "vivant" } }))).toEqual({ code: "bad_field", field: "sections.identity" });
    expect(boardInfoProblem(sheet({ related: { boards: [{ board: "../x" }] } }))).toEqual({ code: "bad_field", field: "sections.related" });
    expect(boardInfoProblem(sheet({ watch: { items: ["x".repeat(2001)] } }))).toEqual({ code: "bad_field", field: "sections.watch" });
    expect(boardInfoProblem(sheet({ tech: { text: 3 } }))?.field).toBe("sections.tech");
    expect(boardInfoProblem({ boardId: "../b1", sections: {} })).toEqual({ code: "bad_field", field: "boardId" });
    expect(boardInfoProblem({ boardId: "b1" })).toEqual({ code: "bad_field", field: "sections" });
    expect(boardInfoProblem([])).toEqual({ code: "not_object" });
    // A section of a newer version is kept, unchecked.
    expect(boardInfoProblem(sheet({ costs: { anything: 1 } }))).toBeNull();
  });
});
