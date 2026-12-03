// Appearance: a palette (TOD-132) in its dark or light mode (or the system's),
// and compact cards. The choice is in the settings; it is applied as attributes
// on <html>, which the stylesheet reads (data-palette, data-theme, data-density).
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AppSettings } from "../types";
import { isTauri } from "./backend";
import { APPEARANCE_KEY, readAppearance, resolveMode, resolvePalette, type Appearance } from "./appearance";
import { setWindowGlass } from "./glass";

const darkQuery = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null);

/** The appearance the settings ask for, put back when a preview ends. */
let chosen: Appearance | null = null;

/** Shows a palette on the whole page while the pointer is on its vignette; null puts the chosen one back. */
export function previewAppearance(appearance: Appearance | null) {
  const shown = appearance ?? chosen;
  if (shown) apply(shown, false);
}

/** Puts an appearance on the page, and on the window's title bar. */
function apply({ palette, mode }: Appearance, titleBar = true) {
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.dataset.theme = mode;
  // The native title bar follows too; refused or unsupported, it keeps the system's.
  if (titleBar && isTauri) getCurrentWindow().setTheme(mode).catch(() => {});
}

/** Applies the appearance settings to the page (and the window's title bar), and returns the mode shown. */
export function useAppearance(settings: Pick<AppSettings, "theme" | "palette" | "compact">): "dark" | "light" {
  const [systemDark, setSystemDark] = useState(() => darkQuery()?.matches ?? true);
  useEffect(() => {
    const query = darkQuery();
    if (!query) return;
    const change = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  const palette = resolvePalette(settings.palette);
  const mode = resolveMode(palette, settings.theme, systemDark);
  useEffect(() => {
    const appearance = { palette: palette.id, mode };
    chosen = appearance;
    apply(appearance);
    void setWindowGlass(!!palette.glass);
    // For the small windows, which share this storage and follow its changes.
    try {
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
    } catch {
      // No storage: the small windows keep the base look.
    }
  }, [palette.id, palette.glass, mode]);

  const compact = !!settings.compact;
  useEffect(() => {
    if (compact) document.documentElement.dataset.density = "compact";
    else delete document.documentElement.dataset.density;
  }, [compact]);

  return mode;
}

/** The small windows' appearance: the main window's, from the storage they share, kept up to date. */
export function followStoredAppearance() {
  const read = () => {
    let raw: string | null;
    try {
      raw = localStorage.getItem(APPEARANCE_KEY);
    } catch {
      return;
    }
    const appearance = readAppearance(raw);
    if (appearance) apply(appearance);
  };
  read();
  window.addEventListener("storage", (e) => {
    if (e.key === APPEARANCE_KEY) read();
  });
}
