import { describe, expect, it } from "vitest";
import { isWindows11, opaqueColor } from "./glass";
import { resolvePalette } from "./appearance";

describe("the Glass theme's window (TOD-133)", () => {
  it("asks for Mica on Windows 11 only", () => {
    expect(isWindows11("Windows", "15.0.0")).toBe(true);
    expect(isWindows11("Windows", "13.0.0")).toBe(true);
    // Windows 10 reports 1 to 10.
    expect(isWindows11("Windows", "10.0.0")).toBe(false);
    expect(isWindows11("macOS", "15.0.0")).toBe(false);
    expect(isWindows11("Windows", undefined)).toBe(false);
    expect(isWindows11("Windows", "x")).toBe(false);
  });

  it("puts the window back to the theme's background, opaque", () => {
    expect(opaqueColor("#0e0d11")).toEqual([14, 13, 17, 255]);
    expect(opaqueColor(" #FFFFFF ")).toEqual([255, 255, 255, 255]);
    expect(opaqueColor("rgba(0,0,0,0)")).toEqual([14, 13, 17, 255]);
  });

  it("is the one palette that lets the desktop through", () => {
    expect(resolvePalette("verre").glass).toBe(true);
    expect(resolvePalette("base").glass).toBeFalsy();
    expect(resolvePalette("verre").modes).toEqual(["dark", "light"]);
  });
});
