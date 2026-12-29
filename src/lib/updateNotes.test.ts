import { describe, expect, it } from "vitest";
import { notesSince, updateNotes, USUAL } from "./updateNotes";

describe("an update's notes (TOD-125)", () => {
  it("are shown when the release has some, not for the usual sentence", () => {
    expect(updateNotes("  **Installe partout.**\n\n- Archive à part.\n")).toBe("**Installe partout.**\n\n- Archive à part.");
    expect(updateNotes("Mise à jour installable depuis le bouton de Todoom.")).toBeNull();
    expect(updateNotes("")).toBeNull();
    expect(updateNotes(undefined)).toBeNull();
    expect(updateNotes(null)).toBeNull();
  });
});

describe("the notes of the versions skipped (TOD-304)", () => {
  const history = [
    { version: "0.9.0", notes: "- Nine." },
    { version: "0.41.0", notes: "- Forty-one." },
    { version: "0.40.0", notes: "- Forty.\n" },
    { version: "0.39.0", notes: "- Thirty-nine." },
  ];
  const release = { version: "0.41.0", body: "- Forty-one.", rawJson: { history } };

  it("come after the release's own, newest first, without those already installed", () => {
    expect(notesSince(release, "0.39.0")).toBe("# v0.41.0\n\n- Forty-one.\n\n# v0.40.0\n\n- Forty.");
    expect(notesSince(release, "0.38.0")).toMatch(/v0\.41\.0[^]*v0\.40\.0[^]*v0\.39\.0/);
  });

  it("are not there when none was skipped: the notes alone, without a number", () => {
    expect(notesSince(release, "0.40.0")).toBe("- Forty-one.");
    expect(notesSince(release, undefined)).toBe("- Forty-one.");
  });

  it("are shown even when the last version has none of its own", () => {
    expect(notesSince({ ...release, body: USUAL }, "0.39.0")).toBe("# v0.40.0\n\n- Forty.");
  });

  it("are left out of a latest.json that has none, or something else in their place", () => {
    for (const rawJson of [undefined, {}, { history: "x" }, { history: [null, 3, {}, { version: "0.40.0" }, { version: "../x", notes: "y" }] }])
      expect(notesSince({ ...release, rawJson }, "0.39.0")).toBe("- Forty-one.");
  });
});
