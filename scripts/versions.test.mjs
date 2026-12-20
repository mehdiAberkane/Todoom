import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION_FILES, versionProblems, versionsOf } from "./versions.mjs";

const read = (file) => readFileSync(file, "utf8");

describe("the version of the files (TOD-239)", () => {
  it("is the same in every file that carries it, compose.yaml included", () => {
    const versions = versionsOf(read);
    expect(Object.keys(versions)).toEqual(Object.keys(VERSION_FILES));
    expect(versionProblems(versions)).toEqual([]);
    const version = versions["package.json"];
    expect(versionProblems(versions, `v${version}`)).toEqual([]);
  });

  it("refuses a tag that doesn't name it, files that disagree, and a file without it", () => {
    const same = Object.fromEntries(Object.keys(VERSION_FILES).map((f) => [f, "1.2.3"]));
    expect(versionProblems(same, "v1.2.3")).toEqual([]);
    expect(versionProblems(same, "v1.2.4")).toEqual(["le tag v1.2.4 ne correspond pas à la version des fichiers (1.2.3) : attendu v1.2.3"]);
    expect(versionProblems(same, "1.2.3")).toHaveLength(1);
    expect(versionProblems({ ...same, "compose.yaml": "1.2.2" }, "v1.2.3")[0]).toMatch(/^versions différentes : .*compose\.yaml 1\.2\.2/);
    expect(versionProblems({ ...same, "src-tauri/Cargo.lock": null })).toEqual(["src-tauri/Cargo.lock : version introuvable"]);
  });

  it("reads each file as scripts/release.mjs writes it", () => {
    const files = {
      "src-tauri/tauri.conf.json": '{\n  "productName": "Todoom",\n  "version": "2.0.0"\n}',
      "package.json": '{\n  "name": "todoom",\n  "version": "2.0.0"\n}',
      "package-lock.json": '{\n  "name": "todoom",\n  "version": "2.0.0",\n  "packages": { "": { "name": "todoom",\n      "version": "2.0.0" } }\n}',
      "src-tauri/Cargo.toml": '[package]\nname = "todoom"\nversion = "2.0.0"\n\n[dependencies]\nserde = { version = "1" }',
      "src-tauri/Cargo.lock": '[[package]]\nname = "tauri"\nversion = "2.9.0"\n\n[[package]]\nname = "todoom"\r\nversion = "2.0.0"\n',
      "compose.yaml": "services:\n  todoom:\n    image: ghcr.io/mehdiaberkane/todoom:2.0.0\n",
    };
    expect(versionProblems(versionsOf((f) => files[f]), "v2.0.0")).toEqual([]);
  });
});
