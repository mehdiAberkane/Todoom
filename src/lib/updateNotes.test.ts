import { describe, expect, it } from "vitest";
import { updateNotes } from "./updateNotes";

describe("an update's notes (TOD-125)", () => {
  it("are shown when the release has some, not for the usual sentence", () => {
    expect(updateNotes("  **Installe partout.**\n\n- Archive à part.\n")).toBe("**Installe partout.**\n\n- Archive à part.");
    expect(updateNotes("Mise à jour installable depuis le bouton de Todoom.")).toBeNull();
    expect(updateNotes("")).toBeNull();
    expect(updateNotes(undefined)).toBeNull();
    expect(updateNotes(null)).toBeNull();
  });
});
