import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { history, nameNext, NOTES_FILE, sectionOf } from "./releaseNotes.mjs";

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

describe("the notes of the versions before (TOD-304)", () => {
  const text = "## Prochaine version\n\n- D.\n\n## v0.10.0\n\n- C.\n\n## v0.9.1\n\n## v0.9.0\r\n\r\n- A.\r\n";

  it("are the ones with a section, newest first, never a later one", () => {
    expect(history(text, "v0.10.0")).toEqual([{ version: "0.10.0", notes: "- C." }, { version: "0.9.0", notes: "- A." }]);
    expect(history(text, "v0.9.1")).toEqual([{ version: "0.9.0", notes: "- A." }]);
    expect(history(text, "v0.10.0", 1)).toHaveLength(1);
    expect(history("# Notes\n", "v0.10.0")).toEqual([]);
  });

  it("stay small enough for the variable release.yml passes them in (128 KB on Linux)", () => {
    const real = readFileSync(new URL(`../${NOTES_FILE}`, import.meta.url), "utf8");
    expect(Buffer.byteLength(JSON.stringify(history(real, "v999.0.0")))).toBeLessThan(100_000);
  });
});

describe("the published Docker image (TOD-147)", () => {
  it("is run by compose.yaml in the version of the app, which release.mjs keeps in step", () => {
    const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const { version } = JSON.parse(read("package.json"));
    expect(read("compose.yaml")).toContain(`image: ghcr.io/mehdiaberkane/todoom:${version}`);
  });
});
