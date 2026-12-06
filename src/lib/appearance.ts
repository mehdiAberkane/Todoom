// Appearance choices, without the page: what the settings ask for, and what is shown.
import type { AppSettings } from "../types";

export type ThemeChoice = NonNullable<AppSettings["theme"]>;
export const THEMES: ThemeChoice[] = ["dark", "light", "system"];

/** A palette: a set of colours, fonts and patterns (src/themes.css), with the modes it has. */
export interface Palette {
  id: string;
  /** Both modes follow the theme setting; one alone is always shown. */
  modes: readonly ("dark" | "light")[];
  /** The desktop shows through the main window, where the system allows it (src/lib/glass.ts). */
  glass?: boolean;
}

/** The palettes, in the order the settings show them. The first is the default. */
export const PALETTES: readonly Palette[] = [
  { id: "base", modes: ["dark", "light"] },
  { id: "foret", modes: ["dark", "light"] },
  { id: "verre", modes: ["dark", "light"], glass: true },
  { id: "contraste", modes: ["dark", "light"] },
  { id: "neon", modes: ["dark"] },
  { id: "manga", modes: ["dark", "light"] },
  { id: "papier", modes: ["light"] },
  { id: "terminal", modes: ["dark"] },
  { id: "sakura", modes: ["dark", "light"] },
  { id: "ocean", modes: ["dark", "light"] },
];

export const DEFAULT_PALETTE = PALETTES[0].id;

/** The palette shown: the chosen one, or the base one when none is chosen or this version doesn't know it. */
export function resolvePalette(id: string | undefined): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}

/** The mode shown for a palette: the theme setting's, unless the palette has only one. */
export function resolveMode(palette: Palette, choice: AppSettings["theme"], systemDark: boolean): "dark" | "light" {
  const wanted = resolveTheme(choice, systemDark);
  return palette.modes.includes(wanted) ? wanted : palette.modes[0];
}

/** What the small windows (quick capture, PR/MR popup) read to look like the main one: kept in this computer's storage. */
export const APPEARANCE_KEY = "todoom-appearance";

export interface Appearance {
  palette: string;
  mode: "dark" | "light";
}

/** The appearance stored by the main window, or null when there is none or it is unreadable. */
export function readAppearance(raw: string | null): Appearance | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Appearance>;
    if (typeof v?.palette !== "string" || (v.mode !== "dark" && v.mode !== "light")) return null;
    return { palette: resolvePalette(v.palette).id, mode: v.mode };
  } catch {
    return null;
  }
}

/** The theme shown: dark unless light is chosen, or the system is light and followed. */
export function resolveTheme(choice: AppSettings["theme"], systemDark: boolean): "dark" | "light" {
  if (choice === "light") return "light";
  if (choice === "system") return systemDark ? "dark" : "light";
  return "dark";
}

/** What covers a background image to keep cards readable: the theme's background colour, `dim` of it (darkening on a dark theme, lightening on a light one). */
export function veilOf(dim: number): string {
  const veil = `color-mix(in srgb, var(--bg) ${Math.round(dim * 100)}%, transparent)`;
  return `linear-gradient(${veil}, ${veil})`;
}
