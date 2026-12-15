import { describe, expect, it } from "vitest";
import { missedUpdate, releasePage } from "./missedUpdate";

describe("an update that was not installed (TOD-198)", () => {
  it("is told while the app still runs an older version", () => {
    expect(missedUpdate("0.31.1", "0.31.0")).toBe("0.31.1");
    expect(missedUpdate("0.31.10", "0.31.9")).toBe("0.31.10");
    expect(missedUpdate("1.0.0", "0.99.9")).toBe("1.0.0");
  });

  it("is not once installed, or overtaken by a later one", () => {
    expect(missedUpdate("0.31.1", "0.31.1")).toBeNull();
    expect(missedUpdate("0.31.1", "0.32.0")).toBeNull();
    expect(missedUpdate("0.31.9", "0.31.10")).toBeNull();
    expect(missedUpdate(null, "0.31.0")).toBeNull();
  });

  it("links to the release, to install it by hand", () => {
    expect(releasePage("0.31.1")).toBe("https://github.com/mehdiAberkane/Todoom/releases/tag/v0.31.1");
  });
});
