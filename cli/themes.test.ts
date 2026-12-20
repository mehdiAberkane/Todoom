import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PALETTES } from "../src/lib/appearance";

const css = readFileSync(join(__dirname, "..", "src", "themes.css"), "utf8");
const baseCss = readFileSync(join(__dirname, "..", "src", "App.css"), "utf8");

/** The variables of one block of themes.css (or of another stylesheet), by name. */
function block(selector: string, sheet = css): Record<string, string> {
  const start = sheet.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const body = sheet.slice(sheet.indexOf("{", start) + 1, sheet.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("the palettes of themes.css", () => {
  it("has a block for every palette but the base one, for each of its modes", () => {
    for (const p of PALETTES.filter((x) => x.id !== "base")) {
      if (p.modes.includes("dark")) expect(css).toContain(`[data-palette="${p.id}"] {`);
      if (p.modes.includes("light")) expect(css).toContain(`[data-palette="${p.id}"][data-theme="light"]`);
    }
  });
});

describe("the chart tooltips (TOD-202)", () => {
  /** #rrggbb from a color of the sheet: a variable is followed, a light transparency ignored. */
  const hex = (vars: Record<string, string>, name: string): string => {
    const value = vars[name];
    const ref = value.match(/^var\(--([\w-]+)\)$/);
    if (ref) return hex(vars, ref[1]);
    const rgba = value.match(/^rgba\((\d+), (\d+), (\d+), 0\.9\d*\)$/);
    const color = rgba ? `#${rgba.slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : value;
    expect(color, name).toMatch(/^#[\da-f]{6}$/);
    return color;
  };
  const modes = PALETTES.flatMap((p) => p.modes.map((mode) => [p.id, mode, p.modes[0]] as const));

  it.each(modes)("read at WCAG AA (4.5:1): %s, %s", (id, mode, first) => {
    // What applies to the page, in the order of the stylesheets: a light block is laid over the dark one.
    const vars = {
      ...block(":root, [data-palette]", baseCss),
      ...(mode === "light" ? block(':root[data-theme="light"], [data-palette][data-theme="light"]', baseCss) : {}),
      ...(id === "base" ? {} : block(`[data-palette="${id}"]`)),
      ...(id !== "base" && mode !== first ? block(`[data-palette="${id}"][data-theme="${mode}"]`) : {}),
    };
    expect(contrast(hex(vars, "tip-text"), hex(vars, "tip-bg"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the floating menus of the Verre palette (TOD-206)", () => {
  const rgb = (c: string) => {
    if (c.startsWith("#")) return { hex: c, alpha: 1 };
    const m = c.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/);
    expect(m, c).not.toBeNull();
    return { hex: `#${m!.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`, alpha: Number(m![4]) };
  };
  const modes = [
    ["dark", '[data-palette="verre"]'],
    ["light", '[data-palette="verre"][data-theme="light"]'],
  ] as const;

  for (const [mode, selector] of modes) {
    it(`are solid and read at WCAG AA (4.5:1), ${mode}`, () => {
      const page = block(selector);
      const menu = block(`:root${selector} :is(.sort-options, .link-results)`);
      for (const surface of ["card", "card-hover"]) {
        expect(rgb(menu[surface]).alpha, surface).toBe(1);
        for (const text of ["text", "muted", "accent-2"]) {
          expect(contrast(page[text], menu[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // The selection bar and the undo toast float on the panel colour: nearly solid.
      expect(rgb(page.panel).alpha).toBeGreaterThanOrEqual(0.95);
    });
  }
});

describe("the high contrast palette (TOD-141)", () => {
  const modes = {
    dark: block('[data-palette="contraste"]'),
    light: block('[data-palette="contraste"][data-theme="light"]'),
  };
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover", "accent-soft"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];

  for (const [mode, vars] of Object.entries(modes)) {
    it(`reads at WCAG AAA (7:1) on every surface, in ${mode} mode`, () => {
      for (const text of TEXTS) {
        for (const surface of SURFACES) {
          // The accent fills the primary buttons in the light mode (white text on it); it is checked there.
          if (mode === "light" && (text === "accent" || text === "accent-2") && surface === "accent-soft") continue;
          expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(7);
        }
      }
    });

    it(`has text on the accent, a border and a focus ring that stand out, in ${mode} mode`, () => {
      expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(7);
      expect(contrast(vars["on-accent"], vars["accent-2"])).toBeGreaterThanOrEqual(7);
      expect(contrast(vars.border, vars.bg)).toBeGreaterThanOrEqual(7);
      expect(contrast(vars.focus, vars.bg)).toBeGreaterThanOrEqual(7);
    });

    it(`has no translucent colour, in ${mode} mode`, () => {
      for (const [name, value] of Object.entries(vars)) {
        expect(value, name).not.toMatch(/rgba|transparent|color-mix|\/\s*0?\.\d/);
      }
    });
  }

  it("is pure black and white, with a yellow accent in the dark mode", () => {
    expect(modes.dark.bg).toBe("#000000");
    expect(modes.dark.text).toBe("#ffffff");
    expect(modes.light.bg).toBe("#ffffff");
    expect(modes.light.text).toBe("#000000");
    expect(modes.dark.accent).toBe("#ffd500");
  });

  it("switches off animation, blur and shadows, and rings the focus", () => {
    const rules = css.slice(css.indexOf("The rules the variables can't carry"));
    expect(rules).toMatch(/animation: none !important/);
    expect(rules).toMatch(/transition: none !important/);
    expect(rules).toMatch(/backdrop-filter: none !important/);
    expect(rules).toMatch(/:focus-visible \{ outline: 4px solid var\(--focus\)/);
    expect(rules).toMatch(/\* \{ border-width: 2px; \}/);
  });
});

describe("the Néon palette (TOD-140)", () => {
  const vars = block('[data-palette="neon"]');
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];

  it("is dark only", () => {
    expect(PALETTES.find((p) => p.id === "neon")?.modes).toEqual(["dark"]);
    expect(css).not.toContain('[data-palette="neon"][data-theme="light"]');
  });

  it("reads at WCAG AA (4.5:1) on every surface", () => {
    for (const text of TEXTS) {
      for (const surface of SURFACES) {
        expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("has text on the accents, and edges (borders, the columns' pink and cyan) at 3:1", () => {
    expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars["on-accent"], vars["accent-2"])).toBeGreaterThanOrEqual(4.5);
    for (const edge of ["border", "accent", "accent-2"]) {
      for (const surface of ["bg", "panel", "column"]) {
        expect(contrast(vars[edge], vars[surface]), `${edge} on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("draws the sun and the grid in CSS, behind the panels, and moves nothing", () => {
    const rules = css.slice(css.indexOf("The setting sun"));
    expect(rules).toMatch(/body::before/);
    expect(rules).toMatch(/perspective\(/);
    expect(rules).toMatch(/z-index: -1/);
    const neon = css.slice(css.indexOf("Néon (TOD-140)"), css.indexOf("Manga (TOD-134)"));
    expect(neon).not.toMatch(/animation|@keyframes|transition/);
    expect(neon).not.toMatch(/url\(/);
  });
});

describe("the Manga palette (TOD-134)", () => {
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];
  const modes = [
    ["dark", '[data-palette="manga"]'],
    ["light", '[data-palette="manga"][data-theme="light"]'],
  ] as const;

  it("has both modes", () => {
    expect(PALETTES.find((p) => p.id === "manga")?.modes).toEqual(["dark", "light"]);
  });

  for (const [mode, selector] of modes) {
    const vars = block(selector);
    it(`reads at WCAG AA (4.5:1) on every surface, ${mode}`, () => {
      for (const text of TEXTS) {
        for (const surface of SURFACES) {
          expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`has text on the accent and ink edges at 3:1, ${mode}`, () => {
      expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
      for (const surface of ["bg", "panel", "column", "card"]) {
        expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
        expect(contrast(vars["manga-ink"], vars[surface]), `ink on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("draws the screentone and the speed lines in CSS, and moves nothing", () => {
    const manga = css.slice(css.indexOf("Manga (TOD-134)"), css.indexOf("Papier (TOD-139)"));
    expect(manga).toMatch(/radial-gradient/);
    expect(manga).toMatch(/repeating-linear-gradient/);
    expect(manga).not.toMatch(/animation|@keyframes|transition/);
    expect(manga).not.toMatch(/url\(/);
    expect(manga).not.toMatch(/@font-face/);
  });
});

describe("the Papier palette (TOD-139)", () => {
  const vars = block('[data-palette="papier"]');
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];

  it("is light only", () => {
    expect(PALETTES.find((p) => p.id === "papier")?.modes).toEqual(["light"]);
  });

  it("reads at WCAG AA (4.5:1) on every surface", () => {
    for (const text of TEXTS) {
      for (const surface of SURFACES) {
        expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("has text on the accent, and borders at 3:1", () => {
    expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
    for (const surface of ["bg", "panel", "column", "card"]) {
      expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("draws the notebook lines, the tape and the grain in CSS, and moves nothing", () => {
    const papier = css.slice(css.indexOf("Papier (TOD-139)"), css.indexOf("Terminal (TOD-138)"));
    expect(papier).toMatch(/repeating-linear-gradient/);
    expect(papier).toMatch(/\.card\.claimed::before/);
    expect(papier).toMatch(/feTurbulence/);
    expect(papier).not.toMatch(/animation|@keyframes|transition/);
    expect(papier).not.toMatch(/@font-face/);
    // The only url() is the inline SVG of the grain: nothing is fetched.
    for (const m of papier.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^"data:image\/svg\+xml,/);
  });
});

describe("the Terminal palette (TOD-138)", () => {
  const vars = block('[data-palette="terminal"]');
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];

  it("is dark only", () => {
    expect(PALETTES.find((p) => p.id === "terminal")?.modes).toEqual(["dark"]);
    expect(css).not.toContain('[data-palette="terminal"][data-theme="light"]');
  });

  it("reads at WCAG AA (4.5:1) on every surface", () => {
    for (const text of TEXTS) {
      for (const surface of SURFACES) {
        expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("has text on the accent, and borders at 3:1", () => {
    expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
    for (const surface of ["bg", "panel", "column"]) {
      expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("is monospace, square, glowing and scanlined, and moves nothing", () => {
    const terminal = css.slice(css.indexOf("Terminal (TOD-138)"), css.indexOf("Sakura (TOD-137)"));
    expect(vars.font).toMatch(/monospace$/);
    expect(terminal).toMatch(/border-radius: 0/);
    expect(terminal).toMatch(/text-shadow/);
    expect(terminal).toMatch(/repeating-linear-gradient/);
    expect(terminal).not.toMatch(/animation|@keyframes|transition|@font-face|url\(/);
  });
});

describe("the Sakura palette (TOD-137)", () => {
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];
  const modes = [
    ["dark", '[data-palette="sakura"]'],
    ["light", '[data-palette="sakura"][data-theme="light"]'],
  ] as const;

  it("has both modes", () => {
    expect(PALETTES.find((p) => p.id === "sakura")?.modes).toEqual(["dark", "light"]);
  });

  for (const [mode, selector] of modes) {
    const vars = block(selector);
    it(`reads at WCAG AA (4.5:1) on every surface, ${mode}`, () => {
      for (const text of TEXTS) {
        for (const surface of SURFACES) {
          expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`has text on the accent and borders at 3:1, ${mode}`, () => {
      expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
      for (const surface of ["bg", "panel", "column"]) {
        expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("draws the petals from an inline SVG, and moves nothing", () => {
    const sakura = css.slice(css.indexOf("Sakura (TOD-137)"), css.indexOf("Océan (TOD-136)"));
    expect(sakura).toMatch(/body::before/);
    expect(sakura).not.toMatch(/animation|@keyframes|transition|@font-face/);
    for (const m of sakura.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^"data:image\/svg\+xml,/);
  });
});

describe("the Océan palette (TOD-136)", () => {
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];
  const modes = [
    ["dark", '[data-palette="ocean"]'],
    ["light", '[data-palette="ocean"][data-theme="light"]'],
  ] as const;

  it("has both modes", () => {
    expect(PALETTES.find((p) => p.id === "ocean")?.modes).toEqual(["dark", "light"]);
  });

  for (const [mode, selector] of modes) {
    const vars = block(selector);
    it(`reads at WCAG AA (4.5:1) on every surface, ${mode}`, () => {
      for (const text of TEXTS) {
        for (const surface of SURFACES) {
          expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`has text on the accent and borders at 3:1, ${mode}`, () => {
      expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
      for (const surface of ["bg", "panel", "column"]) {
        expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("draws the glow and the bubbles in CSS, and moves nothing", () => {
    const ocean = css.slice(css.indexOf("Océan (TOD-136)"));
    expect(ocean).toMatch(/ocean-glow/);
    expect(ocean).toMatch(/body::before/);
    expect(ocean).not.toMatch(/animation|@keyframes|transition|@font-face/);
    for (const m of ocean.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^"data:image\/svg\+xml,/);
  });
});

describe("the Forêt palette (TOD-135)", () => {
  const SURFACES = ["bg", "sidebar", "panel", "column", "card", "card-hover"];
  const TEXTS = ["text", "muted", "accent", "accent-2", "accent-text", "ok", "ok-text", "danger-text", "warn-text", "blocked-text", "merged", "info"];
  const modes = [
    ["dark", '[data-palette="foret"]'],
    ["light", '[data-palette="foret"][data-theme="light"]'],
  ] as const;

  for (const [mode, selector] of modes) {
    const vars = block(selector);
    it(`reads at WCAG AA (4.5:1) on every surface, ${mode}`, () => {
      for (const text of TEXTS) {
        for (const surface of SURFACES) {
          expect(contrast(vars[text], vars[surface]), `${text} ${vars[text]} on ${surface} ${vars[surface]}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`has text on the accent and borders at 3:1, ${mode}`, () => {
      expect(contrast(vars["on-accent"], vars.accent)).toBeGreaterThanOrEqual(4.5);
      for (const surface of ["bg", "panel", "column"]) {
        expect(contrast(vars.border, vars[surface]), `border on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  for (const [mode, selector] of modes) {
    it(`gives the column menus their own colours, darker than the cards they cover, ${mode} (TOD-148)`, () => {
      const cards = block(selector);
      const menu = block(`:root${selector} .sort-options`);
      for (const text of ["text", "muted", "accent-2"]) {
        for (const surface of ["card", "card-hover"]) {
          expect(contrast(menu[text], menu[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(luminance(menu.card)).toBeLessThan(luminance(cards.card));
      expect(contrast(menu.border, cards.card), "border against the cards behind").toBeGreaterThanOrEqual(3);
    });
  }

  it("outlines the label pills, so that a green label stays visible on the green columns", () => {
    const foret = css.slice(css.indexOf("Forêt (TOD-135)"), css.indexOf("Contraste élevé"));
    expect(foret).toMatch(/\.card-label \{[^}]*border: 1px solid/);
  });
});
