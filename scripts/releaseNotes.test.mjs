import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nameNext, sectionOf } from "./releaseNotes.mjs";

const notes = "# Notes\n\nIntro.\n\n## Prochaine version\n\n- Archive à part.\n- Rond orange.\n\n## v0.20.0\r\n\r\n- Réglages.\r\n";

describe("release notes (TOD-125)", () => {
  it("reads one version's section, up to the next one", () => {
    expect(sectionOf(notes, "Prochaine version")).toBe("- Archive à part.\n- Rond orange.");
    expect(sectionOf(notes, "v0.20.0")).toBe("- Réglages.");
    expect(sectionOf(notes, "v0.19.0")).toBeNull();
    expect(sectionOf("## Prochaine version\n\n", "Prochaine version")).toBeNull();
  });

  it("names the next version at release time, and only when it has something to say", () => {
    const named = nameNext(notes, "0.21.0");
    expect(sectionOf(named, "v0.21.0")).toBe("- Archive à part.\n- Rond orange.");
    expect(sectionOf(named, "Prochaine version")).toBeNull();
    expect(sectionOf(named, "v0.20.0")).toBe("- Réglages.");
    expect(nameNext("## Prochaine version\n", "0.21.0")).toBeNull();
    expect(nameNext("# Notes\n", "0.21.0")).toBeNull();
  });
});

describe("the published Docker image (TOD-147)", () => {
  it("is run by compose.yaml in the version of the app, which release.mjs keeps in step", () => {
    const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const { version } = JSON.parse(read("package.json"));
    expect(read("compose.yaml")).toContain(`image: ghcr.io/mehdiaberkane/todoom:${version}`);
  });
});
