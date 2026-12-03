import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { PALETTES, readAppearance, resolveMode, resolvePalette, resolveTheme, veilOf } from "./appearance";
import { mergeEdits } from "./merge";
import { cardProblem, settingsProblem } from "./validate";

describe("theme", () => {
  it("stays dark unless light is chosen, or the system is light and followed", () => {
    expect(resolveTheme(undefined, false)).toBe("dark");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("veils a background image with the theme's own background colour", () => {
    expect(veilOf(0.4)).toBe("linear-gradient(color-mix(in srgb, var(--bg) 40%, transparent), color-mix(in srgb, var(--bg) 40%, transparent))");
  });

  it("accepts the appearance settings and refuses an unknown theme", () => {
    const base = { background: null, backgroundDim: 0.4, language: null, updatedAt: "" };
    expect(settingsProblem({ ...base, theme: "system", compact: true })).toBeNull();
    expect(settingsProblem({ ...base, theme: "sepia" })).not.toBeNull();
    expect(settingsProblem({ ...base, compact: "yes" })).not.toBeNull();
  });
});

describe("palettes (TOD-132)", () => {
  it("shows the base palette when none is chosen or this version doesn't know it", () => {
    expect(resolvePalette(undefined).id).toBe("base");
    expect(resolvePalette("foret").id).toBe("foret");
    expect(resolvePalette("from-a-newer-version").id).toBe("base");
    expect(new Set(PALETTES.map((p) => p.id)).size).toBe(PALETTES.length);
  });

  it("follows the light or dark setting, unless the palette has one mode only", () => {
    const both = resolvePalette("base");
    expect(resolveMode(both, "light", true)).toBe("light");
    expect(resolveMode(both, "system", true)).toBe("dark");
    const lightOnly = { id: "papier", modes: ["light"] as const };
    expect(resolveMode(lightOnly, "dark", true)).toBe("light");
    expect(resolveMode(lightOnly, undefined, false)).toBe("light");
  });

  it("reads the appearance the main window stored for the small ones, and nothing broken", () => {
    expect(readAppearance('{"palette":"foret","mode":"light"}')).toEqual({ palette: "foret", mode: "light" });
    expect(readAppearance('{"palette":"unknown","mode":"dark"}')).toEqual({ palette: "base", mode: "dark" });
    expect(readAppearance('{"palette":"foret","mode":"sepia"}')).toBeNull();
    expect(readAppearance("not json")).toBeNull();
    expect(readAppearance(null)).toBeNull();
  });

  it("accepts any palette id in the settings, so a newer one is never refused, but not a path", () => {
    const base = { background: null, backgroundDim: 0.4, language: null, updatedAt: "" };
    expect(settingsProblem({ ...base, palette: "foret" })).toBeNull();
    expect(settingsProblem({ ...base, palette: "from-a-newer-version" })).toBeNull();
    expect(settingsProblem({ ...base, palette: "../x" })).not.toBeNull();
    expect(settingsProblem({ ...base, palette: 3 })).not.toBeNull();
  });
});

describe("card color", () => {
  const card = { id: "c", boardId: "b", columnId: "x", order: 0, title: "T", description: "", labels: [], priority: null, due: null, checklist: [], links: [], branch: null, mergeRequest: null, claimedBy: null, archivedAt: null, createdAt: "", updatedAt: "" } as Card;

  it("is optional, a color or null", () => {
    expect(cardProblem(card)).toBeNull();
    expect(cardProblem({ ...card, color: "#3a86ff" })).toBeNull();
    expect(cardProblem({ ...card, color: null })).toBeNull();
    expect(cardProblem({ ...card, color: 3 })).not.toBeNull();
  });

  it("is saved with the other edits, on top of a change made elsewhere", () => {
    const elsewhere = { ...card, title: "Renamed elsewhere" };
    expect(mergeEdits(card, { ...card, color: "#3a86ff" }, elsewhere)).toEqual({ ...elsewhere, color: "#3a86ff" });
  });
});
