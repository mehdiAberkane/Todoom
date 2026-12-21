import release from "../../.github/workflows/release.yml?raw";
import { afterAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineEdit } from "../components/ui";
import { colorName } from "./colorNames";
import { CARD_COLORS, LABEL_COLORS } from "./utils";
import { formatSize } from "./attachments";
import { trapTarget } from "./focusTrap";
import { getLang, setLang, t } from "./i18n";
import { SHORTCUTS } from "./keys";
import { USUAL } from "./updateNotes";

describe("the keyboard stays in a window", () => {
  const items = ["close", "title", "save"];

  it("wraps at both ends and lets the browser move in between", () => {
    expect(trapTarget(items, "save", true, false)).toBe("close");
    expect(trapTarget(items, "close", true, true)).toBe("save");
    expect(trapTarget(items, "title", true, false)).toBeNull();
    expect(trapTarget(items, "title", true, true)).toBeNull();
  });

  it("comes back in from outside, and from the window itself", () => {
    expect(trapTarget(items, "elsewhere", false, false)).toBe("close");
    expect(trapTarget(items, "elsewhere", false, true)).toBe("save");
    expect(trapTarget(items, "window", true, false)).toBeNull();
    expect(trapTarget(items, "window", true, true)).toBe("save");
    expect(trapTarget([], null, false, false)).toBeNull();
  });
});

describe("what a screen reader announces (TOD-255)", () => {
  const before = getLang();
  afterAll(() => setLang(before));

  it("has a name for each colour offered, in the interface's language", () => {
    for (const lang of ["fr", "en"] as const) {
      setLang(lang);
      const names = [...CARD_COLORS, ...LABEL_COLORS].map(colorName);
      expect(names.filter((n) => n.startsWith("#"))).toEqual([]);
      expect(new Set(names).size).toBe(LABEL_COLORS.length);
    }
    expect(colorName("#123456")).toBe("#123456");
  });

  it("renames from a button, named by its text", () => {
    setLang("fr");
    const html = renderToStaticMarkup(createElement(InlineEdit, { value: "Todoom", onSave: () => {}, label: "Nom du tableau" }));
    expect(html).toMatch(/^<button type="button"[^>]*>Todoom<\/button>$/);
    expect(html).toContain("F2");
  });
});

describe("nothing stays in French in English", () => {
  const before = getLang();
  afterAll(() => setLang(before));

  it("writes sizes and key names in the interface's language", () => {
    setLang("en");
    expect([formatSize(900), formatSize(2048), formatSize(3 * 1024 * 1024)]).toEqual(["900 B", "2 KB", "3.0 MB"]);
    const keys = SHORTCUTS.map(([k]) => k.replace(/\{(\w+)\}/g, (_, name) => t(`key.${name}` as "key.esc"))).join(" ");
    expect(keys).toContain("Shift");
    expect(keys).not.toMatch(/Maj|Entrée|Échap|clic\b|[{}]/);
  });

  it("recognises the sentence release.yml writes for a version without notes", () => {
    expect(release).toContain(`body="${USUAL}"`);
  });
});
