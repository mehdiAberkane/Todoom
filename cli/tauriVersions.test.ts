// `tauri build` refuses an npm package and a Rust crate of Tauri whose major or
// minor versions differ. Only the release runs it, so this checks it on each PR.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const minor = (version: string) => version.split(".").slice(0, 2).join(".");

describe("Tauri versions", () => {
  const npm = JSON.parse(read("package-lock.json")).packages as Record<string, { version: string }>;
  const crates = new Map([...read("src-tauri/Cargo.lock").matchAll(/name = "([^"]+)"\r?\nversion = "([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const pairs = Object.keys(JSON.parse(read("package.json")).dependencies)
    .filter((name) => name === "@tauri-apps/api" || name.startsWith("@tauri-apps/plugin-"))
    .map((name) => [name, name === "@tauri-apps/api" ? "tauri" : name.replace("@tauri-apps/", "tauri-")]);

  it.each(pairs)("%s and %s are on the same minor version", (name, crate) => {
    expect(minor(npm[`node_modules/${name}`].version)).toBe(minor(crates.get(crate)!));
  });
});
