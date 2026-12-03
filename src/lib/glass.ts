// The Glass theme's window (TOD-133): on Windows 11, the system's Mica effect
// behind a transparent page, so the desktop shows through, blurred. Elsewhere
// (Windows 10, macOS, a browser) the theme draws its own backdrop instead: a
// transparent window on macOS needs Tauri's private macOS API, left out.
// The window is made transparent only while the theme is shown, from the page:
// the base theme's window stays as it was.
import { Effect, getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isTauri } from "./backend";

type Rgba = [number, number, number, number];

/** Windows 11 or later, from the client hints: Windows 11 reports a platform version of 13 or more. */
export function isWindows11(platform: string | undefined, platformVersion: string | undefined): boolean {
  if (platform !== "Windows" || !platformVersion) return false;
  const major = Number(platformVersion.split(".")[0]);
  return Number.isFinite(major) && major >= 13;
}

/** A "#rrggbb" colour, opaque; the fallback when it is not one. */
export function opaqueColor(hex: string, fallback: Rgba = [14, 13, 17, 255]): Rgba {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), 255] : fallback;
}

/** Whether this window can show Mica: the main window of the app, on Windows 11. */
async function canShowMica(): Promise<boolean> {
  if (!isTauri || getCurrentWindow().label !== "main") return false;
  const hints = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ platform?: string; platformVersion?: string }> } }).userAgentData;
  if (!hints) return false;
  try {
    const { platform, platformVersion } = await hints.getHighEntropyValues(["platformVersion"]);
    return isWindows11(platform, platformVersion);
  } catch {
    return false;
  }
}

let shown = false;
/** The last request wins: a quick change of theme never leaves the window in an older state. */
let request = 0;

/**
 * Shows the desktop through the window (glass: true) or puts the window back
 * (false). Sets data-glass="native" on <html> while the system's effect is on,
 * which the stylesheet reads to drop its own backdrop. Never throws: refused or
 * unsupported, the theme keeps its own backdrop.
 */
export async function setWindowGlass(glass: boolean) {
  const mine = ++request;
  const root = document.documentElement;
  if (glass && (await canShowMica())) {
    try {
      // Mica takes the window's light or dark look, which useAppearance sets to `mode`.
      await getCurrentWindow().setEffects({ effects: [Effect.Mica] });
      await getCurrentWebviewWindow().setBackgroundColor([0, 0, 0, 0]);
      if (mine !== request) return;
      shown = true;
      root.dataset.glass = "native";
      return;
    } catch {
      // Falls through to the theme's own backdrop.
    }
  }
  if (mine !== request) return;
  delete root.dataset.glass;
  if (!shown) return;
  shown = false;
  try {
    await getCurrentWindow().clearEffects();
    const bg = getComputedStyle(root).getPropertyValue("--bg");
    await getCurrentWebviewWindow().setBackgroundColor(opaqueColor(bg));
  } catch {
    // The page paints its own background over the window anyway.
  }
}
