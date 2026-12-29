// The release notes (docs/notes-de-version.md): one « ## » section per version,
// « ## Prochaine version » for the one being written. Plain functions, used by
// scripts/release.mjs and tested in releaseNotes.test.mjs. Run by release.yml:
// node scripts/releaseNotes.mjs v1.2.3   → the last versions' notes, as JSON (TOD-304)

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const NOTES_FILE = "docs/notes-de-version.md";
export const NEXT_TITLE = "Prochaine version";

/** The text of the section titled `title` (« ## title »), trimmed; null when absent or empty. */
export function sectionOf(text, title) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}

/**
 * The notes with « Prochaine version » named after the version released (v1.2.3);
 * null when there is nothing to name (no such section, or an empty one).
 */
export function nameNext(text, version) {
  if (!sectionOf(text, NEXT_TITLE)) return null;
  return text.replace(/^## Prochaine version[ \t]*$/m, `## v${version}`);
}

/** How many versions latest.json carries the notes of: who is further behind reads the last ones. */
export const HISTORY = 10;

/**
 * The notes of `tag` (v1.2.3) and of the versions before it, newest first, as the file
 * has them. Versions without a section are not in it.
 */
export function history(text, tag, count = HISTORY) {
  const versions = [...text.matchAll(/^## (v\d+\.\d+\.\d+)[ \t]*\r?$/gm)].map((m) => m[1]);
  const key = (v) => v.slice(1).split(".").reduce((n, part) => n * 10_000 + Number(part), 0);
  return versions
    .filter((v) => key(v) <= key(tag))
    .sort((a, b) => key(b) - key(a))
    .map((v) => ({ version: v.slice(1), notes: sectionOf(text, v) }))
    .filter((v) => v.notes)
    .slice(0, count);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.argv[2] ?? "";
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Version attendue, comme v1.2.3 : ${tag}`);
  console.log(JSON.stringify(history(readFileSync(NOTES_FILE, "utf8"), tag)));
}
