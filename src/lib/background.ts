// The background image shared by the computers: a file of its own at the top of the data
// folder (background-<hash>.json, `{ "image": "data:image/…" }`), whose name settings.json
// holds (TOD-254). Inside settings.json it was read, compared and written again whole with
// every shared setting. A computer's own image stays in its own settings file.
import type { AppSettings } from "../types";
import { isBackgroundFile } from "./dataPaths";

/** A name from the image itself: two computers putting the same one away write the same file. */
export function backgroundFileOf(image: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < image.length; i++) {
    const c = image.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `background-${hex(a ^ (b >>> 13))}${hex(b ^ (a >>> 16))}.json`;
}

/** The shared settings with their image, once its file is read. One still inside settings.json (an older version's) wins. */
export function withImage(settings: AppSettings, images: ReadonlyMap<string, string>): AppSettings {
  const { backgroundFile, ...rest } = settings;
  if (!backgroundFile) return settings;
  if (settings.background) return rest;
  const image = images.get(backgroundFile);
  return image ? { ...settings, background: image } : settings;
}

/** The shared settings as settings.json holds them: the image's file named, not the image. */
const inFile = (settings: AppSettings): AppSettings => (settings.backgroundFile && settings.background ? { ...settings, background: null } : settings);

export interface SettingsWrite {
  /** What the app shows. */
  shown: AppSettings;
  /** settings.json, and as it was before. */
  file: AppSettings;
  before: AppSettings;
  /** The image's file to write first, and the one nobody names any more. */
  add: { path: string; content: { image: string } } | null;
  drop: string | null;
}

/** How a change of the shared settings is written. An image not read yet (Drive is downloading it) is kept. */
export function writeSettings(before: AppSettings, next: AppSettings): SettingsWrite {
  const { backgroundFile: old, ...rest } = next;
  const had = before.backgroundFile;
  const name = next.background ? backgroundFileOf(next.background) : had && !before.background ? had : undefined;
  const shown: AppSettings = name ? { ...rest, backgroundFile: name } : rest;
  return {
    shown,
    file: inFile(shown),
    before: inFile(before),
    add: next.background && name && name !== had ? { path: name, content: { image: next.background } } : null,
    drop: [had, old].find((f) => f && f !== name && isBackgroundFile(f)) ?? null,
  };
}
