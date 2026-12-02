import { describe, expect, it } from "vitest";
import type { AppSettings } from "../types";
import { applyPatch, asShared, LOCAL_KEYS, mergeSettings, parseLocal, settingOrigin, splitSave } from "./localSettings";

const base = (more: Partial<AppSettings> = {}): AppSettings => ({ background: null, backgroundDim: 0.45, language: "fr", updatedAt: "2026-12-01T00:00:00.000Z", ...more });

describe("mergeSettings", () => {
  it("reads this computer's setting, else the shared one, else the default", () => {
    const merged = mergeSettings({ language: "fr", updatedAt: "u" } as AppSettings, { theme: "light" });
    expect(merged).toMatchObject({ theme: "light", language: "fr", backgroundDim: 0.45, background: null });
    expect(settingOrigin(base(), { theme: "light" }, "theme")).toBe("computer");
    expect(settingOrigin(base(), { theme: "light" }, "language")).toBe("shared");
    expect(settingOrigin(base(), {}, "compact")).toBe("default");
  });

  it("follows the shared settings for what this computer doesn't hold, even once they change", () => {
    const local = { compact: true };
    expect(mergeSettings(base({ theme: "dark" }), local).theme).toBe("dark");
    expect(mergeSettings(base({ theme: "system" }), local)).toMatchObject({ theme: "system", compact: true });
  });

  it("takes null for the default value on this computer", () => {
    const shared = base({ myWorkColumns: ["En cours"], language: "en", backgroundDim: 0.2 });
    const merged = mergeSettings(shared, { myWorkColumns: null, language: null, backgroundDim: null });
    expect(merged.myWorkColumns).toBeUndefined();
    expect("myWorkColumns" in merged).toBe(false);
    expect(merged.language).toBeNull();
    expect(merged.backgroundDim).toBe(0.45);
  });

  it("never lets a computer hold the settings of the whole folder", () => {
    expect(LOCAL_KEYS).not.toContain("inbox");
    expect(LOCAL_KEYS).not.toContain("updatedAt");
    const merged = mergeSettings(base({ inbox: true }), { inbox: false, readingCopy: false, weeklySummary: false });
    expect(merged.inbox).toBe(true);
    expect(merged.readingCopy).toBeUndefined();
    expect(settingOrigin(base({ inbox: true }), { inbox: false }, "inbox")).toBe("shared");
  });
});

describe("parseLocal", () => {
  it("reads nothing from no file, and ignores what a computer can't hold", () => {
    expect(parseLocal(null)).toEqual({ local: {}, problem: null });
    expect(parseLocal(JSON.stringify({ theme: "light", inbox: false, zz: 1, updatedAt: "x" }))).toEqual({ local: { theme: "light" }, problem: null });
  });

  it("reports an unreadable file, and keeps none of it", () => {
    expect(parseLocal("{oops")).toEqual({ local: {}, problem: { code: "invalid_json" } });
    expect(parseLocal("[]")).toEqual({ local: {}, problem: { code: "not_object" } });
    expect(parseLocal(JSON.stringify({ theme: "pink", compact: true }))).toEqual({ local: {}, problem: { code: "bad_field", field: "theme" } });
  });
});

describe("splitSave", () => {
  it("writes a change to this computer's file only, the shared settings untouched", () => {
    const shared = base({ theme: "dark" });
    const { base: newBase, patch } = splitSave(shared, {}, { ...mergeSettings(shared, {}), theme: "light" });
    expect(newBase).toBeNull();
    expect(patch).toEqual({ set: { theme: "light" }, remove: [] });
  });

  it("writes only what changed, never a copy of the shared settings", () => {
    const shared = base({ theme: "dark", compact: true, myWorkColumns: ["En cours"] });
    const local = { snapshotKeep: 7 };
    const { patch } = splitSave(shared, local, { ...mergeSettings(shared, local), backgroundDim: 0.6 });
    expect(patch).toEqual({ set: { backgroundDim: 0.6 }, remove: [] });
    expect(applyPatch(local, patch)).toEqual({ snapshotKeep: 7, backgroundDim: 0.6 });
  });

  it("follows the shared settings again once a setting is put back to their value", () => {
    const shared = base({ theme: "dark" });
    const local = { theme: "light", compact: true };
    const { patch } = splitSave(shared, local, { ...mergeSettings(shared, local), theme: "dark" });
    expect(patch).toEqual({ set: {}, remove: ["theme"] });
    expect(applyPatch(local, patch)).toEqual({ compact: true });
  });

  it("keeps a setting cleared on this computer as null, its default", () => {
    const shared = base({ myWorkColumns: ["En cours"] });
    const { patch } = splitSave(shared, {}, { ...mergeSettings(shared, {}), myWorkColumns: undefined });
    expect(patch.set).toEqual({ myWorkColumns: null });
  });

  it("writes the settings of the whole folder to the shared file", () => {
    const shared = base({ theme: "dark" });
    const local = { theme: "light" };
    const { base: newBase, patch } = splitSave(shared, local, { ...mergeSettings(shared, local), inbox: false });
    expect(newBase).toMatchObject({ theme: "dark", inbox: false });
    expect(patch).toEqual({ set: {}, remove: [] });
  });

  it("compares settings made of objects by their content", () => {
    const shared = base({ notifications: { enabled: true, due: false } });
    const { base: newBase, patch } = splitSave(shared, {}, { ...mergeSettings(shared, {}), notifications: { due: false, enabled: true } });
    expect(newBase).toBeNull();
    expect(patch).toEqual({ set: {}, remove: [] });
  });
});

describe("asShared", () => {
  it("makes this computer's settings the shared ones", () => {
    const shared = base({ theme: "dark", myWorkColumns: ["En cours"], inbox: false });
    const made = asShared(shared, { theme: "light", myWorkColumns: null });
    expect(made).toMatchObject({ theme: "light", language: "fr", inbox: false });
    expect("myWorkColumns" in made).toBe(false);
  });
});

describe("names", () => {
  it("every setting a computer holds has a name, in French and in English", async () => {
    const { setLang, t } = await import("./i18n");
    for (const lang of ["fr", "en"] as const) {
      setLang(lang);
      for (const key of LOCAL_KEYS) expect(t(`local.key.${key}` as "local.key.theme"), `${lang} ${key}`).not.toBe(`local.key.${key}`);
    }
    setLang("fr");
  });
});
