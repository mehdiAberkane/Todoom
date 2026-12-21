import { describe, expect, it } from "vitest";
import type { AppSettings } from "../types";
import { backgroundFileOf, withImage, writeSettings } from "./background";
import { allowed, isBackgroundFile, isRestorable } from "./dataPaths";
import { DEFAULT_SETTINGS, keepSame, parse } from "./loadFolder";
import { asShared, mergeSettings } from "./localSettings";

const image = "data:image/jpeg;base64,AAAA";
const other = "data:image/png;base64,BBBB";
const name = backgroundFileOf(image);
const settings = (more: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, updatedAt: "2026-12-21T08:00:00.000Z", ...more });
const file = (path: string, value: unknown) => ({ path, content: JSON.stringify(value) });

describe("the shared background image, in its own file (TOD-254)", () => {
  it("names the file from the image", () => {
    expect(isBackgroundFile(name)).toBe(true);
    expect(backgroundFileOf(image)).toBe(name);
    expect(backgroundFileOf(other)).not.toBe(name);
  });

  it("lets only such a name be written, restored and removed", () => {
    expect(allowed(name, "write")).toBe(true);
    expect(allowed(name, "remove")).toBe(true);
    expect(isRestorable(name)).toBe(true);
    for (const trap of ["background-.json", "background.json", "background-a (1).json", "background-..json", "background-a.json.exe", "x/background-a.json"]) expect(allowed(trap, "write"), trap).toBe(false);
  });

  it("moves an image out of settings.json, which then names its file", () => {
    const write = writeSettings(settings({ background: image }), settings({ background: image }));
    expect(write.add).toEqual({ path: name, content: { image } });
    expect(write.file).toMatchObject({ background: null, backgroundFile: name });
    expect(write.before.background).toBe(image);
    expect(write.shown).toMatchObject({ background: image, backgroundFile: name });
    expect(write.drop).toBeNull();
  });

  it("writes neither the image nor its file again with another setting", () => {
    const shown = settings({ background: image, backgroundFile: name });
    const write = writeSettings(shown, { ...shown, language: "en" });
    expect(write).toMatchObject({ add: null, drop: null, before: { background: null }, file: { background: null, backgroundFile: name, language: "en" } });
  });

  it("removes the file of an image replaced or taken off", () => {
    const shown = settings({ background: image, backgroundFile: name });
    expect(writeSettings(shown, { ...shown, background: other })).toMatchObject({ add: { path: backgroundFileOf(other) }, drop: name });
    const off = writeSettings(shown, { ...shown, background: null });
    expect(off).toMatchObject({ add: null, drop: name });
    expect(off.file.backgroundFile).toBeUndefined();
  });

  it("keeps the image Drive hasn't brought yet", () => {
    const waiting = settings({ backgroundFile: name });
    expect(writeSettings(waiting, { ...waiting, language: "en" })).toMatchObject({ add: null, drop: null, file: { backgroundFile: name } });
  });

  it("shows on a second computer, from the two files", () => {
    const { file: written, add } = writeSettings(settings(), settings({ background: image }));
    const files = [file("settings.json", written), file(add!.path, add!.content)];
    expect(files[0].content).not.toContain("base64");
    const data = parse(files);
    expect(data.settings.background).toBe(image);
    expect(data.issues).toEqual([]);
    expect(parse([files[0]]).settings.background).toBeNull();
  });

  it("refuses a file that isn't an image", () => {
    const data = parse([file("settings.json", settings({ backgroundFile: name })), file(name, { image: 'x");}' })]);
    expect(data.settings.background).toBeNull();
    expect(data.issues).toEqual([{ path: name, reason: { code: "bad_field", field: "image" } }]);
  });

  it("follows an image an older version wrote inside settings.json", () => {
    expect(withImage(settings({ background: other, backgroundFile: name }), new Map([[name, image]]))).toMatchObject({ background: other });
    expect(withImage(settings({ background: other, backgroundFile: name }), new Map()).backgroundFile).toBeUndefined();
  });

  it("keeps the same settings object when nothing changed", () => {
    const files = [file("settings.json", settings({ backgroundFile: name })), file(name, { image })];
    const first = parse(files);
    expect(keepSame(first, parse(files)).settings).toBe(first.settings);
    const changed = keepSame(first, parse([file("settings.json", settings({ backgroundFile: name, language: "en" })), files[1]]));
    expect(changed.settings.language).toBe("en");
  });

  it("gives this computer's image to the others, or takes the shared one off", () => {
    const base = settings({ background: image, backgroundFile: name });
    expect(mergeSettings(base, { background: null }).background).toBeNull();
    expect(writeSettings(base, asShared(base, { background: other })).file.backgroundFile).toBe(backgroundFileOf(other));
    expect(writeSettings(base, asShared(base, { background: null }))).toMatchObject({ drop: name, file: { background: null } });
  });
});
