// The version written in each file that carries it (TOD-239): they must all be the
// same, and a release tag must name it. scripts/release.mjs writes them together;
// release.yml's guard job refuses a tag that doesn't match them.
//
//   node scripts/versions.mjs            -> the files agree (exit 0) or not (exit 1)
//   node scripts/versions.mjs v1.2.3     -> and the tag names their version
//
// Plain node, no dependency: it runs before anything is installed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Where each file keeps the version: the first match's group 1. */
export const VERSION_FILES = {
  "src-tauri/tauri.conf.json": /"version": "([^"]+)"/,
  "package.json": /"version": "([^"]+)"/,
  "package-lock.json": /"name": "todoom",\s*"version": "([^"]+)"/,
  "src-tauri/Cargo.toml": /^version = "([^"]+)"/m,
  "src-tauri/Cargo.lock": /name = "todoom"\r?\nversion = "([^"]+)"/,
  "compose.yaml": /image: ghcr\.io\/mehdiaberkane\/todoom:(\S+)/,
};

/** The version of each file; null where it isn't found. */
export function versionsOf(read) {
  return Object.fromEntries(Object.entries(VERSION_FILES).map(([file, pattern]) => [file, pattern.exec(read(file))?.[1] ?? null]));
}

/** What is wrong, in French; empty when every file has the same version, and the tag (if given) names it. */
export function versionProblems(versions, tag) {
  const problems = Object.entries(versions)
    .filter(([, v]) => v === null)
    .map(([file]) => `${file} : version introuvable`);
  const found = [...new Set(Object.values(versions).filter((v) => v !== null))];
  if (found.length > 1) problems.push(`versions différentes : ${Object.entries(versions).map(([f, v]) => `${f} ${v}`).join(", ")}`);
  if (tag !== undefined && found.length === 1 && tag !== `v${found[0]}`) problems.push(`le tag ${tag} ne correspond pas à la version des fichiers (${found[0]}) : attendu v${found[0]}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2];
  const versions = versionsOf((file) => readFileSync(file, "utf8"));
  const problems = versionProblems(versions, tag);
  for (const p of problems) console.log(`::error::${p}`);
  if (problems.length) process.exit(1);
  console.log(`Version ${Object.values(versions)[0]}${tag ? `, tag ${tag}` : ""} : cohérent.`);
}
