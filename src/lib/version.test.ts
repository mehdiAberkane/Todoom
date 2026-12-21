import { describe, expect, it } from "vitest";
import { appAhead, isNewer, presencePath } from "./version";

describe("the command against the app (TOD-263)", () => {
  it("compares x.y.z versions, and nothing else", () => {
    expect(isNewer("0.35.0", "0.34.9")).toBe(true);
    expect(isNewer("0.34.10", "0.34.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.34.0", "0.34.0")).toBe(false);
    expect(isNewer("0.33.0", "0.34.0")).toBe(false);
    for (const wrong of ["dev", "0.35", "0.35.0-beta", "9999999.0.0", 35, null]) expect(isNewer(wrong, "0.34.0")).toBe(false);
    expect(isNewer("0.35.0", "dev")).toBe(false);
  });

  it("gives the app's version from its presence file only when it is ahead", () => {
    expect(appAhead({ host: "PC", at: "x", version: "0.35.0" }, "0.34.0")).toBe("0.35.0");
    expect(appAhead({ host: "PC", at: "x", version: "0.34.0" }, "0.34.0")).toBeNull();
    expect(appAhead({ host: "PC", at: "x" }, "0.34.0")).toBeNull();
    expect(appAhead(null, "0.34.0")).toBeNull();
    expect(presencePath("PC Main/é")).toBe(".presence/PC_Main__.json");
  });
});
