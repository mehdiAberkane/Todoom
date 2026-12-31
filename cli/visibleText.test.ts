import { describe, expect, it } from "vitest";
import { visibleText } from "./visibleText";

describe("visibleText", () => {
  it("writes out what a terminal would obey or not show", () => {
    expect(visibleText("a\u001b[2Kb")).toBe("a\\u001b[2Kb");
    expect(visibleText("secret\rok")).toBe("secret\\u000dok");
    expect(visibleText("\u009b1A \u202etxt\u200b \u{e0041}")).toBe("\\u009b1A \\u202etxt\\u200b \\u{e0041}");
  });

  it("leaves ordinary text as it is", () => {
    expect(visibleText("Étape 1\r\n\t- « à faire » 🧠")).toBe("Étape 1\n\t- « à faire » 🧠");
  });
});
